import type { Context, Env, MiddlewareHandler } from "hono";
import { createElement, Fragment } from "react";
import type { ReactNode } from "react";
import { isMediaTypeAcceptable } from "./accept";

declare const rscRenderPropsMarker: unique symbol;

export interface RscRenderProps {
  /** @internal Keeps the unaugmented interface from accepting arbitrary values. */
  [rscRenderPropsMarker]?: never;
}

export interface RscLayoutProps extends RscRenderProps {
  children?: ReactNode;
}

export type RscLayout = (
  props: RscLayoutProps
) => ReactNode | Promise<ReactNode>;

export interface RscRendererComponentProps extends RscLayoutProps {
  Layout: RscLayout;
}

export type RscRendererComponent<E extends Env = Env> = (
  props: RscRendererComponentProps,
  c: Context<E>
) => ReactNode | Promise<ReactNode>;

export type RscRepresentation = "html" | "rsc";
export type RscNegotiationResult = RscRepresentation | "not-acceptable";

export interface RscRequestNegotiation<E extends Env = Env> {
  negotiate: (c: Context<E>) => RscNegotiationResult;
  varyHeaders: readonly [string, ...string[]];
}

export interface RscRendererOptions<E extends Env = Env> {
  getNonce?: (c: Context<E>) => string | undefined;
  negotiation?: RscRequestNegotiation<E>;
  onError?: (error: unknown, c: Context<E>) => void;
  renderHtml?: RenderHtml;
  renderRsc?: RenderRsc;
}

export interface RenderRscOptions {
  onError?: (error: unknown) => void;
  request: Request;
  signal: AbortSignal;
}

export interface RenderHtmlOptions extends RenderRscOptions {
  nonce?: string;
}

export type RenderHtml = (
  rscStream: ReadableStream<Uint8Array>,
  options: RenderHtmlOptions
) => Promise<ReadableStream<Uint8Array>>;

export type RenderRsc = (
  node: ReactNode,
  options: RenderRscOptions
) => ReadableStream<Uint8Array> | Promise<ReadableStream<Uint8Array>>;

type RscRenderPropsArgument =
  Record<never, never> extends RscRenderProps
    ? [props?: RscRenderProps]
    : [props: RscRenderProps];

declare module "hono" {
  interface ContextRenderer {
    // biome-ignore lint/style/useShorthandFunctionType: Hono exposes ContextRenderer as an augmentable interface.
    (
      content: ReactNode,
      ...props: RscRenderPropsArgument
    ): Response | Promise<Response>;
  }
}

const HTML_CONTENT_TYPE = "text/html;charset=utf-8";
const RSC_CONTENT_TYPE = "text/x-component;charset=utf-8";
const RSC_CACHE_CONTROL = "private, no-store";
const NONCE_HTML_CACHE_CONTROL = "private, no-store";
const DEFAULT_VARY_HEADERS = ["RSC", "Accept"] as const;
const HTTP_FIELD_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;

const DEFAULT_LAYOUT: RscLayout = ({ children }) =>
  createElement(Fragment, null, children);

async function defaultRenderHtml(
  rscStream: ReadableStream<Uint8Array>,
  options: RenderHtmlOptions
): Promise<ReadableStream<Uint8Array>> {
  // import.meta.viteRsc.import is statically transformed by @vitejs/plugin-rsc.
  const ssrEntry = await import.meta.viteRsc.import<
    typeof import("./entry.ssr")
  >("./entry.ssr", { environment: "ssr" });
  return ssrEntry.renderHtml(rscStream, {
    nonce: options.nonce,
    onError: options.onError,
    signal: options.signal,
  });
}

async function defaultRenderRsc(
  node: ReactNode,
  options: RenderRscOptions
): Promise<ReadableStream<Uint8Array>> {
  const { renderToReadableStream } = await import(
    "@vitejs/plugin-rsc/rsc/server"
  );
  return renderToReadableStream(node, {
    onError: options.onError,
    signal: options.signal,
  });
}

function withVary(
  c: Context,
  response: Response,
  names: readonly string[]
): Response {
  const contextHeaders = c.res.headers;
  const contextVary = contextHeaders.get("Vary");
  const currentValue = contextVary ?? response.headers.get("Vary") ?? "";
  const existing = currentValue
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  if (existing.includes("*")) {
    return response;
  }
  const normalized = new Set(existing.map((name) => name.toLowerCase()));
  for (const name of names) {
    const trimmedName = name.trim();
    const normalizedName = trimmedName.toLowerCase();
    if (trimmedName && !normalized.has(normalizedName)) {
      existing.push(trimmedName);
      normalized.add(normalizedName);
    }
  }
  const vary = existing.join(", ");
  // Hono copies existing context headers over returned response headers.
  if (contextVary !== null) {
    contextHeaders.set("Vary", vary);
  }
  response.headers.set("Vary", vary);
  return response;
}

function normalizeVaryHeaders(
  names: readonly [string, ...string[]]
): readonly [string, ...string[]] {
  if (names.length === 0) {
    throw new TypeError(
      "Custom RSC negotiation requires at least one Vary header"
    );
  }

  const normalizedNames: string[] = [];
  const seenNames = new Set<string>();

  for (const name of names) {
    if (!HTTP_FIELD_NAME_PATTERN.test(name)) {
      throw new TypeError(
        `Invalid Vary header field name: ${JSON.stringify(name)}`
      );
    }

    const normalizedName = name.toLowerCase();
    if (!seenNames.has(normalizedName)) {
      normalizedNames.push(name);
      seenNames.add(normalizedName);
    }
  }

  return normalizedNames as [string, ...string[]];
}

function defaultNegotiate(c: Context): RscNegotiationResult {
  const representation = c.req.header("RSC") === "1" ? "rsc" : "html";
  const contentType =
    representation === "rsc" ? RSC_CONTENT_TYPE : HTML_CONTENT_TYPE;
  return isMediaTypeAcceptable(c.req.header("Accept"), contentType)
    ? representation
    : "not-acceptable";
}

function invalidNegotiationResult(_result: never): never {
  throw new TypeError(
    'Invalid RSC negotiation result; expected "html", "rsc", or "not-acceptable"'
  );
}

function htmlResponse(
  c: Context,
  stream: ReadableStream<Uint8Array>,
  varyHeaders: readonly string[],
  nonce: string | undefined
): Response {
  const response = c.body(stream, {
    headers: { "Content-Type": HTML_CONTENT_TYPE },
  });
  if (nonce !== undefined && !response.headers.has("Cache-Control")) {
    response.headers.set("Cache-Control", NONCE_HTML_CACHE_CONTROL);
  }
  return withVary(c, response, varyHeaders);
}

function rscResponse(
  c: Context,
  stream: ReadableStream<Uint8Array>,
  varyHeaders: readonly string[]
): Response {
  const response = c.body(stream, {
    headers: { "Content-Type": RSC_CONTENT_TYPE },
  });
  if (!response.headers.has("Cache-Control")) {
    response.headers.set("Cache-Control", RSC_CACHE_CONTROL);
  }
  return withVary(c, response, varyHeaders);
}

function notAcceptableResponse(
  c: Context,
  varyHeaders: readonly string[]
): Response {
  return withVary(c, c.body(null, 406), varyHeaders);
}

function createRenderer<E extends Env>(
  c: Context<E>,
  Layout: RscLayout,
  component: RscRendererComponent<E> | undefined,
  options: ResolvedRscRendererOptions<E>
) {
  return async (
    children: ReactNode,
    ...propsArgument: RscRenderPropsArgument
  ): Promise<Response> => {
    const negotiationResult = options.negotiation.negotiate(c);
    switch (negotiationResult) {
      case "not-acceptable":
        return notAcceptableResponse(c, options.negotiation.varyHeaders);
      case "html":
      case "rsc":
        break;
      default:
        return invalidNegotiationResult(negotiationResult);
    }

    const [props] = propsArgument;
    const onErrorHandler = options.onError;
    const onError = onErrorHandler
      ? (error: unknown) => onErrorHandler(error, c)
      : undefined;
    const node = component
      ? createElement(
          (componentProps: RscRendererComponentProps) =>
            component(componentProps, c),
          { ...props, Layout } as RscRendererComponentProps,
          children
        )
      : children;
    const rscStream = await options.renderRsc(node, {
      onError,
      request: c.req.raw,
      signal: c.req.raw.signal,
    });

    if (negotiationResult === "rsc") {
      return rscResponse(c, rscStream, options.negotiation.varyHeaders);
    }

    const nonce = options.getNonce(c);
    return htmlResponse(
      c,
      await options.renderHtml(rscStream, {
        nonce,
        onError,
        request: c.req.raw,
        signal: c.req.raw.signal,
      }),
      options.negotiation.varyHeaders,
      nonce
    );
  };
}

interface ResolvedRscRendererOptions<E extends Env> {
  getNonce: (c: Context<E>) => string | undefined;
  negotiation: RscRequestNegotiation<E>;
  onError?: (error: unknown, c: Context<E>) => void;
  renderHtml: RenderHtml;
  renderRsc: RenderRsc;
}

export function rscRenderer<E extends Env = Env>(
  component?: RscRendererComponent<E>,
  options: RscRendererOptions<E> = {}
): MiddlewareHandler<E> {
  const requestedNegotiation = options.negotiation ?? {
    negotiate: defaultNegotiate,
    varyHeaders: DEFAULT_VARY_HEADERS,
  };
  const negotiation = {
    ...requestedNegotiation,
    varyHeaders: normalizeVaryHeaders(requestedNegotiation.varyHeaders),
  } satisfies RscRequestNegotiation<E>;
  const resolvedOptions = {
    getNonce: options.getNonce ?? (() => undefined),
    negotiation,
    onError: options.onError,
    renderHtml: options.renderHtml ?? defaultRenderHtml,
    renderRsc: options.renderRsc ?? defaultRenderRsc,
  } satisfies ResolvedRscRendererOptions<E>;

  return (c, next) => {
    const currentLayout = (c.getLayout() ?? DEFAULT_LAYOUT) as RscLayout;
    if (component) {
      c.setLayout((props) => component({ ...props, Layout: currentLayout }, c));
    }
    c.setRenderer(createRenderer(c, currentLayout, component, resolvedOptions));
    return next();
  };
}
