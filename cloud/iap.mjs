import { OAuth2Client } from "google-auth-library";

export function checkOwner(owner, audience, client = new OAuth2Client()) {
  if (!owner || !audience) throw Error("Missing IAP configuration");
  let keys, expires = 0;
  return async token => {
    if (!token) return false;
    try {
      if (Date.now() >= expires) {
        keys = (await client.getIapPublicKeys()).pubkeys;
        expires = Date.now() + 300_000;
      }
      const ticket = await client.verifySignedJwtWithCertsAsync(
        token, keys, audience, ["https://cloud.google.com/iap"]);
      const claims = ticket.getPayload();
      return claims?.email === owner && claims.aud === audience && claims.exp > Date.now()/1000;
    } catch {
      return false;
    }
  };
}
