import { DurableObject } from "cloudflare:workers";
import type { Env } from "./types";

export interface VaultRelayStatus {
  connected: boolean;
  vault_sockets: number;
  service: "VaultRelayDO";
}

/**
 * Per-household Durable Object coordinating the persistent outbound WebSocket
 * tunnel from a household's paired Mac/Windows Privacy Vault (`hearth-vault`).
 *
 * Full multiplexed HTTP/SSE tunneling and pairing handshakes land in PR 4.
 */
export class VaultRelayDO extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/status") {
      const sockets = this.ctx.getWebSockets("vault");
      const payload: VaultRelayStatus = {
        connected: sockets.length > 0,
        vault_sockets: sockets.length,
        service: "VaultRelayDO",
      };
      return Response.json(payload);
    }

    return Response.json(
      {
        error: "vault relay tunnel not yet active",
        code: "vault_offline",
      },
      { status: 503 },
    );
  }

  webSocketMessage(_ws: WebSocket, _message: string | ArrayBuffer): void {
    // Multiplexed response & SSE frame routing added in PR 4.
  }

  webSocketClose(_ws: WebSocket, _code: number, _reason: string, _wasClean: boolean): void {
    // Cleanup & offline broadcast added in PR 4.
  }
}
