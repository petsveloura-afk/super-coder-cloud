/**
 * Security layer (pure, unit-tested; additive). Automated scanners hammer every website with requests for files and admin
 * panels this app never has (/.env, /.git, /wp-login.php, /phpmyadmin …). They are answered with a plain 404 at the edge,
 * before any session refresh, database call or page render — less load, nothing for the scanner to learn. Real pages,
 * public forms / bookings / websites and the API never match.
 *
 * Upgrade: more scanner families (router / mail-server / framework debug consoles, key and dump files), double-encoded and
 * backslash traversal, and control characters in the path. The check runs on the DECODED path, so the old "%00" pattern
 * could never match (it is a NUL character by then) — control characters are now tested directly.
 * The newly added panel names are anchored to the FIRST path segment: a real URL always starts with a locale (/he, /ar, /en),
 * so a customer's published website slug such as /he/s/horizon or /he/s/console is never mistaken for a scanner.
 */
const PROBE = [
  /(^|\/)\.(env|git|svn|hg|ds_store|htaccess|htpasswd|aws|ssh|docker|npmrc|vscode|idea)(\/|$|\.)/i,
  /(^|\/)(wp-admin|wp-login\.php|wp-content|wp-includes|xmlrpc\.php|wordpress|wp-json)(\/|$)/i,
  /(^|\/)(phpmyadmin|pma|myadmin|adminer(\.php)?|cgi-bin|server-status|actuator|solr|jenkins|manager\/html)(\/|$)/i,
  /\.(php\d?|asp|aspx|jsp|cgi|env|ini|sql|bak|old|swp|log|yml|yaml|config|conf)$/i,
  /(^|\/)(config\.json|composer\.(json|lock)|package-lock\.json|id_rsa|backup\.(zip|tar|gz)|db\.sqlite)$/i,
  /\.\.(\/|%2f)|%00|<script/i,
  // upgrade: traversal with a backslash, double-encoded separators / dots, and raw control characters (NUL, TAB, CR, LF…)
  /\.\.\\/,
  // (the path is already decoded once here, so an escape that is STILL there — %2e %2f %5c — was double-encoded)
  /%(2e|2f|5c)/i,
  /[\u0000-\u001f\u007f]/,
  // upgrade: first-segment-only scanner families (router / mail / framework debug consoles / API explorers)
  /^\/(boaform|hnap1|owa|ecp|autodiscover|remote\/login|vendor|_profiler|_ignition|telescope|horizon|jmx-console|invoker|struts|fckeditor|ckeditor|elfinder|laravel|storage\/logs|login\.action|graphql|swagger(-ui)?|console)(\/|$|\.)/i,
  // upgrade: key / credential / dump / script files that must never be served
  /\.(pem|key|p12|pfx|kdbx|dump|sh|pl|py|rb|orig|save|tmp|db|sqlite3?)$/i,
];

export function isProbePath(pathname: string): boolean {
  let p = pathname;
  try {
    p = decodeURIComponent(pathname);
  } catch {
    return true; // a malformed escape sequence is never a real page
  }
  return PROBE.some((r) => r.test(p));
}
