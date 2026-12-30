/** An image registry on this machine, in memory, in the parts of the OCI distribution API that are used. */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";

const digestOf = (bytes: Uint8Array) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const MANIFEST = "application/vnd.oci.image.manifest.v1+json";
/** How much an answer gives before it breaks off. */
const BREAK = 300_000;

/** With a login it gives nothing without it. Without one it wants a token that it gives to anyone. */
export async function fakeRegistry(login?: { username: string; password: string }) {
  const blobs = new Map<string, Buffer>();
  /** By digest and by tag. */
  const manifests = new Map<string, Buffer>();
  const uploads = new Map<string, Buffer>();
  const asked: string[] = [];
  /** How many bytes of layers it gave. */
  const given = { bytes: 0 };
  /** How many more answers and pieces break off midway. */
  const breaks = { reads: 0, pieces: 0 };
  const basic = login && Buffer.from(`${login.username}:${login.password}`).toString("base64");

  const server = createServer((request, response) => {
    const { method = "", url = "", headers } = request;
    const { pathname, searchParams } = new URL(url, "http://localhost");
    const [, kind = "", of = ""] = /\/(manifests|blobs\/uploads|blobs)\/(.*)$/.exec(pathname) ?? [];
    const end = (status: number, has: Record<string, string> = {}, body?: Uint8Array) =>
      response.writeHead(status, has).end(body);
    if (basic && headers.authorization !== `Basic ${basic}`)
      return end(401, { "WWW-Authenticate": 'Basic realm="here"' });
    if (pathname === "/token")
      return end(200, {}, Buffer.from(JSON.stringify({ token: searchParams.get("scope") })));
    if (!basic && headers.authorization !== "Bearer pull") {
      const realm = `http://${headers.host}/token`;
      return end(401, { "WWW-Authenticate": `Bearer realm="${realm}",scope="pull"` });
    }
    if (kind) asked.push(`${method} ${kind}`);

    const received: Buffer[] = [];
    request.on("data", (part: Buffer) => {
      received.push(part);
      if (method !== "PATCH" || breaks.pieces === 0) return;
      breaks.pieces -= 1;
      request.socket.destroy();
    });
    request.on("end", () => {
      const body = Buffer.concat(received);
      if (method === "GET" || method === "HEAD") {
        const bytes = kind === "manifests" ? manifests.get(of) : blobs.get(of);
        if (!bytes) return end(kind ? 404 : 200);
        const from = Number(/^bytes=(\d+)-/.exec(headers.range ?? "")?.[1] ?? 0);
        const has = {
          ...{
            "Content-Length": `${bytes.length - from}`,
            "Docker-Content-Digest": digestOf(bytes),
          },
          ...(kind === "manifests" && { "Content-Type": MANIFEST }),
          ...(headers.range && {
            "Content-Range": `bytes ${from}-${bytes.length - 1}/${bytes.length}`,
          }),
        };
        response.writeHead(headers.range ? 206 : 200, has);
        if (method === "HEAD") return response.end();
        const isWhole = kind === "manifests" || breaks.reads === 0 || bytes.length - from <= BREAK;
        const some = bytes.subarray(from, isWhole ? bytes.length : from + BREAK);
        if (kind !== "manifests") given.bytes += some.length;
        if (isWhole) return response.end(some);
        breaks.reads -= 1;
        return response.write(some, () => response.destroy());
      }
      if (kind === "manifests") {
        for (const name of [of, digestOf(body)]) manifests.set(name, body);
        return end(201, { "Docker-Content-Digest": digestOf(body) });
      }
      const id = method === "POST" ? randomUUID() : of;
      const has = Buffer.concat([uploads.get(id) ?? Buffer.alloc(0), body]);
      uploads.set(id, has);
      const Location = `${pathname.slice(0, pathname.indexOf("/blobs/"))}/blobs/uploads/${id}`;
      const digest = searchParams.get("digest");
      if (method !== "PUT" || !digest) return end(202, { Location, Range: `0-${has.length - 1}` });
      if (digestOf(has) !== digest) return end(400);
      blobs.set(digest, has);
      return end(201, { Location, "Docker-Content-Digest": digest });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    ...{ blobs, manifests, asked, given, breaks },
    registry: `127.0.0.1:${typeof address === "object" ? address?.port : 0}`,
    /** Gives it an image with a layer of each of these sizes, and gives its digest. */
    make(sizes: number[]) {
      const add = (mediaType: string, bytes: Buffer) => {
        blobs.set(digestOf(bytes), bytes);
        return { mediaType, size: bytes.length, digest: digestOf(bytes) };
      };
      const layers = sizes.map((size) =>
        add("application/vnd.oci.image.layer.v1.tar", randomBytes(size)),
      );
      const settings = { architecture: "amd64", os: "linux", rootfs: { type: "layers" } };
      const config = add(
        "application/vnd.oci.image.config.v1+json",
        Buffer.from(JSON.stringify(settings)),
      );
      const manifest = Buffer.from(
        JSON.stringify({ schemaVersion: 2, mediaType: MANIFEST, config, layers }),
      );
      manifests.set(digestOf(manifest), manifest);
      return digestOf(manifest);
    },
    stop: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
