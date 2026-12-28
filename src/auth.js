// Only mail that Garmin really sent may reach the chat: anyone who learns the
// address could otherwise post a fake position. Cloudflare checks SPF, DKIM
// and DMARC before the Worker runs and prepends its own Authentication-Results
// header (authserv-id mx.cloudflare.net); headers lower down were written by
// whoever sent the mail and prove nothing, so only the first one is read.

const CLOUDFLARE_AUTHSERV = "mx.cloudflare.net";

// headers: postal-mime's list of { key, value } in the order they appear.
// headerFrom: the address in the From: header.
// allowedSenders: comma-separated addresses (ALLOWED_SENDERS).
// Returns { ok, reason } — reason names the check only, never the mail.
export function checkGarmin(headers, headerFrom, allowedSenders) {
  const from = String(headerFrom || "").trim().toLowerCase();
  const allowed = String(allowedSenders || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!allowed.includes(from)) {
    return { ok: false, reason: "header From is not an allowed sender" };
  }

  const first = (headers || []).find((h) => h.key === "authentication-results");
  if (!first) return { ok: false, reason: "no Authentication-Results header" };
  const results = parseAuthResults(first.value);
  if (results.authserv !== CLOUDFLARE_AUTHSERV) {
    return { ok: false, reason: "first Authentication-Results is not Cloudflare's" };
  }

  const fromOrg = orgDomain(from.split("@")[1] || "");
  const dmarcPass = results.methods.some(
    (m) => m.method === "dmarc" && m.result === "pass" && orgDomain(m.props["header.from"]) === fromOrg,
  );
  const dkimPass = results.methods.some(
    (m) => m.method === "dkim" && m.result === "pass" && orgDomain(m.props["header.d"]) === fromOrg,
  );
  if (dmarcPass || dkimPass) return { ok: true, reason: dmarcPass ? "dmarc pass" : "dkim pass" };
  return { ok: false, reason: `not authenticated (${summary(results)})` };
}

// Garmin signs the mail of every inReach, so the signature does not say whose
// device wrote. The only thing in a mail that names the sender is the name on
// the Garmin account: `name` is that one, `ownerName` the setting OWNER_NAME.
// Any inReach user can give an account the same name, so this tells the owner's
// device from a stranger's, not from an impostor's: against that one the
// Worker's address has to stay unknown (SECURITY.md).
// Returns "yes", "no" or, without the setting, "unset".
export function checkOwner(name, ownerName) {
  const owner = normName(ownerName);
  if (!owner) return "unset";
  return normName(name) === owner ? "yes" : "no";
}

const normName = (s) => String(s || "").normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

// "mx.cloudflare.net; dkim=pass header.d=garmin.com header.s=x; spf=pass ..."
export function parseAuthResults(value) {
  const parts = String(value || "")
    .replace(/\([^()]*\)/g, " ") // RFC 8601 comments
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean);
  const authserv = (parts.shift() || "").split(/\s+/)[0].toLowerCase();
  const methods = parts.map((part) => {
    const [head, ...rest] = part.split(/\s+/);
    const [method = "", result = ""] = head.toLowerCase().split("=");
    const props = {};
    for (const token of rest) {
      const eq = token.indexOf("=");
      if (eq > 0) props[token.slice(0, eq).toLowerCase()] = token.slice(eq + 1).replace(/^"|"$/g, "").toLowerCase();
    }
    return { method, result, props };
  });
  return { authserv, methods };
}

// Organizational domain, good enough for garmin.com and its subdomains:
// the last two labels.
export function orgDomain(domain) {
  const labels = String(domain || "")
    .toLowerCase()
    .replace(/^@/, "")
    .split("@")
    .pop()
    .split(".")
    .filter(Boolean);
  return labels.slice(-2).join(".");
}

// "dkim=pass d=sendgrid.net, spf=pass, dmarc=fail" — methods, results and
// signing domains only: enough to see why Garmin's mail was refused.
function summary(results) {
  return (
    results.methods
      .map((m) => `${m.method}=${m.result}${m.props["header.d"] ? ` d=${m.props["header.d"]}` : ""}`)
      .join(", ") || "no results"
  );
}
