#!/usr/bin/env bash
# check-results.sh -- run on the workstation over results/ and the rig's own files, after the
# scripts and before a commit. Three checks, none of which needs a value:
#   1. No saved result holds anything shaped like a credential: a JSON Web Token, an ASP.NET Core
#      protected payload, or any unbroken run of 40 or more token characters. (The driver's own
#      search, in each flow*-logsearch.json, looked for the run's actual values while it still held
#      them, the results directory among the places searched.)
#   1b. No saved result holds a value where it should hold a name: a query string with a value, a
#      cookie pair whose value is not written <value> or <empty>, a login-state cookie name with
#      its random tail, or an X-CSRF-TOKEN with its value. This covers the results the driver's
#      search could not, because they were written after it: control, compare, hsts, tlshop.
#   2. Nothing in the rig turns certificate checking off: the three spellings that do it appear
#      only in comments, in the guard that refuses one, and in the one setting no saved run uses.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
bad=0
echo "1. shapes of a credential in results/:"
for pattern in 'eyJ[A-Za-z0-9_-]{10,}' 'CfDJ8[A-Za-z0-9_-]{10,}' '[A-Za-z0-9_%-]{40,}'; do
  count=$(grep -rEoh -- "$pattern" "$here/results" 2>/dev/null | wc -l | tr -d ' ')
  echo "   pattern $pattern: $count match(es)"
  [ "$count" = 0 ] || { bad=1; grep -rEl -- "$pattern" "$here/results" | sed 's/^/     in /'; }
done
echo "1b. a value where a name belongs in results/ (every saved result, the ones written after the driver's own search among them):"
for pattern in '[?&][A-Za-z_.-]+=' '__Host-spa-[A-Za-z.*-]+=[^<" ]' '__Host-spa-(corr|nonce)\.[A-Za-z0-9_-]{3,}' '[Xx]-[Cc][Ss][Rr][Ff]-[Tt][Oo][Kk][Ee][Nn][": =]+[A-Za-z0-9_-]{12,}'; do
  count=$(grep -rEoh -- "$pattern" "$here/results" 2>/dev/null | wc -l | tr -d ' ')
  echo "   pattern $pattern: $count match(es)"
  [ "$count" = 0 ] || { bad=1; grep -rEl -- "$pattern" "$here/results" | sed 's/^/     in /'; }
done
echo "2. certificate checking turned off anywhere in the rig:"
grep -nE 'ignoreHTTPSErrors|rejectUnauthorized|secure: *false|RIG_SECURE|--ignore-certificate-errors|NODE_TLS_REJECT_UNAUTHORIZED|proxy_ssl_verify +off|curl .*(-k|--insecure)' \
  "$here"/*.mjs "$here"/*.sh "$here"/front/*.mjs | grep -v 'check-results.sh' | sed 's/^/   /'
echo "   (expected: lib.mjs's comment and its guard in open(); vite.config.mjs's comment and its RIG_SECURE line, which no script sets)"
set_by=$(grep -rn 'RIG_SECURE' "$here"/*.sh "$here"/*.mjs | grep -v 'check-results.sh' | wc -l | tr -d ' ')
[ "$set_by" = 0 ] || { echo "   RIG_SECURE is set by a script"; bad=1; }
[ "$bad" = 0 ] && echo "check-results: nothing found" || echo "check-results: FAILED"
exit $bad
