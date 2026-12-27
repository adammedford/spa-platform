# Roll the registry back

Put the registry's previous content back, under a new revision. The Registry lever: `spactl registry
rollback` republishes the previous object version under a new revision. The registry's revision
only ever rises (`contracts/README.md`), so a rollback is the old content with the next number, never
the old number. Live after one poll interval, with no deployment.

**Who is signed out.** An app whose entry is the same before and after keeps its sessions. An app the
rollback removes, or puts on another client, loses every session as the swap lands. A change that
keeps the client, a secret included, keeps them. A restored secret the provider no longer holds
still breaks the app, for users signed in and not: "Across a secret rotation", below.

Start with the operator session in [README.md](README.md): the cell's entry file sourced
(`set -a; . <entry file>; set +a`; `tools/scripts/cell-common.sh`'s header names its values), `APP`
set to the id of an app the rolled-back registry still holds and `APP_DEFINITION` to that app's
definition file, then the platform configuration (`$CONFIG`) and the tunnel as the README has them.
The app's origin is its definition's `host`:

```bash
ORIGIN="https://$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["host"])' "$APP_DEFINITION")"
```

## Roll back one change

```bash
spactl registry rollback --outputs "$SPA_OUTPUTS_FILE" --config "$CONFIG"
```

It takes the version of `registry/registry.json` before the live one, by its place in the bucket's
version history, raises its revision to one past the live revision, checks it as `registry apply`
would (the schema, the platform configuration's bounds, every release prefix published) and writes
it only if the live object is still the one it read. It prints `Applied revision N` and `Rolled back
to the content of revision M`.

**A second plain rollback goes forward again**, because the version before a rollback is the one it
rolled back from. To go further back, name the revision whose content you want:

```bash
spactl registry rollback --to-revision 12 --outputs "$SPA_OUTPUTS_FILE" --config "$CONFIG"
```

That takes the newest earlier version carrying revision 12.

It refuses, writing nothing, when there is no live registry, no earlier version (or none with that
revision), when the earlier content fails today's checks (a release since made unreachable, an
issuer the gateway no longer has), or when another write landed after it read the live object.

**In that last case do not run the plain command again**: the version before the live one is now the
revision you were leaving, so it would restore that. The refusal names the revision the rollback was
restoring, M. Run the command it prints, with the same other options:

```bash
spactl registry rollback --to-revision M --outputs "$SPA_OUTPUTS_FILE" --config "$CONFIG"
```

That replaces the content that has just landed too, so find out what it was first. A rollback that
already named its revision is run again as it was typed. When the version being restored carries no
revision, the refusal says so: `--to-revision` cannot name it, and a plain rollback would restore a
different version.

## Across a secret rotation

A rollback restores each entry whole, its `clientSecretRef` included, so rolling back past a
[secret rotation](secret-rotation.md) points the app at the older version of its secret. The rollback
still goes through, and for each app or fragment it moves to a lower version of the same parameter
it prints, after `Rolled back to the content of revision M`, a warning that begins:

```text
warning: the rollback restores the client secret of <app> at version <older> of <parameter>, below the live version <newer>
```

With `--dry-run` it prints the same warning, worded `would restore`, and writes nothing. It gives none
for an app or fragment the live registry does not hold, having no version to compare: for one the
rollback brings back, compare the `clientSecretRef` that `spactl app show <app>` prints with the
outputs document yourself.

If the rotation reached its step 7, the provider no longer holds the older secret, and users cannot
sign in to that app. A signed-in user's session stays, but its token refreshes fail, and its API
calls with them once the access token is due for one. When the warning names a fragment, it is that
fragment's own client that fails so, not the app's. `spactl wait` and `/readyz` do not show it: the
older version is still readable in Parameter Store, so the gateway takes the revision. Before step 7
both secrets work; recover before finishing the rotation.

To recover, for each app a warning names, a fragment's warning naming its app too, run `app add`
with that app's definition and the current outputs document, one whose version for it is the
newer one:

```bash
spactl app add <that app's definition file> --outputs "$SPA_OUTPUTS_FILE" --config "$CONFIG"
```

It writes a new revision that keeps the releases the rollback restored and takes everything else in
the entry, its fragments included, from the definition. So the definition must not still hold the
change you rolled back, or this puts it back. If the outputs document still names the older version,
bring it up to date first ([secret-rotation.md](secret-rotation.md), step 4). Then wait for the new
revision as below and sign in to the app.

## Wait for it

```bash
spactl wait --url $ORIGIN --revision N
```

Use the origin of an app the rolled-back registry still holds: `/readyz` answers on any host, but
the hosts-file line must name it.

## If the gateway does not take it

`spactl` and the gateway apply the same validator, but the gateway also resolves every entry's
client secret before a snapshot goes live, which `spactl` does not (ADR-0003: "A snapshot with a
missing or unreadable secret never replaces a working one"). If `/readyz` stays on the old revision
past a few poll intervals, the gateway refused the snapshot whole and kept serving the working one
(ADR-0002). Read why in its log, through the redaction:

```bash
tools/scripts/logs.sh --since 15m
```
