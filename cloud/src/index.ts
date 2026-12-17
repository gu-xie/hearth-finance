import { createApp } from "./app";
import { VaultRelayDO } from "./vaultRelay";

const app = createApp();

export { VaultRelayDO };

export default {
  fetch: app.fetch,
};
