import { SaveArchiveBundleSchema, STORY_VERSION } from "@xueluo/contracts";
import type { ArchiveOptions, SaveArchiveBundle } from "@xueluo/contracts";
import type { SecretStore } from "@xueluo/contracts/ports";
import type { SqliteRepository } from "../storage/index.js";
import { decodeArchive, encodeArchive } from "./archive-codec.js";

const deviceSecretId = "xueluo.archive.device.v1";
const encoder = new TextEncoder();
const associatedDataFor = (version: string) => encoder.encode(`xueluo/full-save/v1/${version}`);
const headerBytes = 29;
const authenticationTagBytes = 16;
const payloadBytes = Math.floor(SaveArchiveBundleSchema.shape.payload.maxLength! / 4) * 3;

function base64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  }
  return btoa(chunks.join(""));
}
function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const decoded = atob(value);
  const bytes = new Uint8Array(decoded.length);
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
  return bytes;
}
export async function sha256(bytes: Uint8Array<ArrayBuffer> | string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", typeof bytes === "string" ? encoder.encode(bytes) : bytes);
  return Array.from(new Uint8Array(digest), (number) => number.toString(16).padStart(2, "0")).join("");
}

export class SaveArchives {
  constructor(private readonly repo: SqliteRepository, private readonly secrets: SecretStore) {}

  private async key(salt: Uint8Array<ArrayBuffer>, options: ArchiveOptions | undefined, create: boolean): Promise<CryptoKey> {
    if (options) {
      if (typeof options.passphrase !== "string" || options.passphrase.length < 8 || options.passphrase.length > 1024) throw new Error("Invalid passphrase");
      const material = await crypto.subtle.importKey("raw", encoder.encode(options.passphrase), "PBKDF2", false, ["deriveKey"]);
      return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 310_000, hash: "SHA-256" }, material,
        { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    }
    const saved = await this.repo.transaction(async () => {
      let value = await this.secrets.get(deviceSecretId);
      if (!value && create) {
        value = base64(crypto.getRandomValues(new Uint8Array(32)));
        await this.secrets.set(deviceSecretId, value);
      }
      return value;
    });
    if (!saved) throw new Error("Archive key unavailable");
    return crypto.subtle.importKey("raw", fromBase64(saved), "AES-GCM", false, ["encrypt", "decrypt"]);
  }

  async export(campaignId: string, options?: ArchiveOptions): Promise<SaveArchiveBundle> {
    const plain = await encodeArchive(await this.repo.exportData(campaignId), payloadBytes - headerBytes - authenticationTagBytes);
    const header = crypto.getRandomValues(new Uint8Array(headerBytes));
    header[0] = options ? 1 : 0;
    const key = await this.key(header.slice(1, 17), options, true);
    const cipher = new Uint8Array(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: header.slice(17), additionalData: associatedDataFor(STORY_VERSION) }, key, plain));
    const packet = new Uint8Array(header.length + cipher.length);
    packet.set(header);
    packet.set(cipher, header.length);
    return SaveArchiveBundleSchema.parse({ format_version: 1, story_version: STORY_VERSION, checksum: await sha256(packet), payload: base64(packet) });
  }

  async import(bundle: SaveArchiveBundle, campaignId: string, options?: ArchiveOptions): Promise<void> {
    const valid = SaveArchiveBundleSchema.parse(bundle);
    const packet = fromBase64(valid.payload);
    if (packet.length <= headerBytes + authenticationTagBytes || packet[0] !== (options ? 1 : 0) || await sha256(packet) !== valid.checksum) {
      throw new Error("Archive verification failed");
    }
    const key = await this.key(packet.slice(1, 17), options, false);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: packet.slice(17, headerBytes), additionalData: associatedDataFor(valid.story_version) }, key, packet.slice(headerBytes));
    const data = await decodeArchive(plain);
    await this.repo.importData(data, campaignId, valid.story_version);
  }
}
