import { createPublicKey, sign } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";

const key = process.env.VAULT_UPDATE_SIGNING_KEY;
const tag = process.env.TAG;
const version = JSON.parse(readFileSync("package.json")).version;
if (tag !== "v" + version) throw Error("Release tag must match the build");
const expected = readFileSync("crates/vault-agent/update.pub", "utf8").trim();
const pub = createPublicKey(key).export({ type: "spki", format: "der" });
if (pub.subarray(-32).toString("hex") !== expected) throw Error("Wrong signing identity");
const files = readdirSync("dist-vault").filter(name => name.endsWith(".update"));
if (files.length !== 1) throw Error("Expected one update payload");
const name = files[0];
const path = "dist-vault/" + name;
const payload = readFileSync(path);
const message = Buffer.concat([Buffer.from(tag + "/" + name + "\n"), payload]);
writeFileSync(path, Buffer.concat([sign(null, message, key), payload]));
