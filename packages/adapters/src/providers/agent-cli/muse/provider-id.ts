/**
 * The Muse CLI (`muse-cli`) on the server's own host, signed in by the operator with
 * `muse-cli auth export`. Kept apart from the descriptor so the deployment model can name it
 * without loading anything else.
 */
export const MUSE_CLI_PROVIDER_ID = "muse-cli";

/** What the deployment's host credentials are, for the existing "Uses this server's own …" line. */
export const MUSE_CLI_CREDENTIAL_SOURCE = "CLI";
