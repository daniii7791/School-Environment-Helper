// AWS Lambda entry point (Function URL with RESPONSE_STREAM invoke mode).
// Converts the Lambda event into a standard Request, runs the app, and streams the Response back.
/* global awslambda */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { handle, loadStaticFiles } from "./app.js";

const staticFiles = loadStaticFiles(join(dirname(fileURLToPath(import.meta.url)), "public"));

function toRequest(event) {
  const headers = new Headers();
  for (const [k, v] of Object.entries(event.headers || {})) headers.set(k, v);
  // Function URLs pass cookies separately from the other headers.
  if (event.cookies?.length) headers.set("cookie", event.cookies.join("; "));

  const method = event.requestContext?.http?.method || "GET";
  const host = event.headers?.host || "localhost";
  const url = `https://${host}${event.rawPath || "/"}${event.rawQueryString ? "?" + event.rawQueryString : ""}`;
  let body;
  if (event.body && method !== "GET" && method !== "HEAD") {
    body = event.isBase64Encoded ? Buffer.from(event.body, "base64") : event.body;
  }
  return new Request(url, { method, headers, body });
}

export const handler = awslambda.streamifyResponse(async (event, responseStream) => {
  let response = await handle(toRequest(event), process.env, staticFiles);

  // Lambda only sends the status code and headers once some body is written.
  // A response with no body (like a redirect) would arrive as a blank 200 download,
  // so give every bodiless response a short text body.
  if (!response.body) {
    const location = response.headers.get("location");
    response = new Response(location ? `Redirecting to ${location}` : String(response.status), {
      status: response.status,
      headers: response.headers,
    });
    response.headers.set("content-type", "text/plain; charset=utf-8");
  }

  const headers = {};
  response.headers.forEach((value, key) => {
    if (key !== "set-cookie") headers[key] = value;
  });
  responseStream = awslambda.HttpResponseStream.from(responseStream, {
    statusCode: response.status,
    headers,
    cookies: response.headers.getSetCookie(),
  });

  if (response.body) {
    for await (const chunk of response.body) responseStream.write(chunk);
  }
  responseStream.end();
});
