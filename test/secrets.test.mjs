import test from "node:test";
import assert from "node:assert/strict";
import { collectSecretValues, redactSecrets } from "../src/remote.mjs";

test("collects short credentials by field name and ignores ordinary values", () => {
  const values = collectSecretValues({
    exits: { direct: { username: "client", password: "pw" }, residential: { upstreamUsername: "proxy-user", upstreamPassword: "x" } },
    cloudflare: { apiToken: "tok" },
    server: { host: "edge.example.net", user: "root" },
  });
  assert.deepEqual(values, ["proxy-user", "client", "tok", "pw", "x"]);
});

test("redacts overlapping secret values from task output", () => {
  assert.equal(redactSecrets("credential=long-secret and short-secret", ["secret", "long-secret"]), "credential=[已隐藏] and short-[已隐藏]");
});
