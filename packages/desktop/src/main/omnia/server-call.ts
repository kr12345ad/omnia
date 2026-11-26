// All computer-control API calls go to the bundled loopback server with the
// active credential: the signed-in client token when there is a session,
// otherwise the per-launch operator credential. No sign-in is required.
import { controlPlaneCall } from "./control-plane"

export async function serverCall(
  path: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  body?: unknown,
): Promise<Record<string, unknown>> {
  return controlPlaneCall(path, method, body)
}
