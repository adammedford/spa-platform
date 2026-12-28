# End every session for an app

Sign every user of one app out at once, leaving every other app's users signed in: for a suspected
session theft, a permission change that must take effect now, or an app's users who must sign in
again for any other reason.

Phase 1 has no command for this, and needs none: the gateway already purges an app's sessions when
its registry entry goes or names a new client. So the sequence is to take the entry out, wait until
the gateway has swapped to that registry and logged a completed purge, and put the entry back
unchanged.

**The app is down between steps 2 and 4**: its host answers 404 for about two poll intervals, and
for longer if step 3 finds a purge that did not complete. To end every session of every app instead,
a gateway deployment does it on one task with sessions in memory, and on the durable session store
it ends none ([deploy.md](deploy.md)).

Start with the operator session in [README.md](README.md): the cell's entry file sourced
(`set -a; . <entry file>; set +a`; `tools/scripts/cell-common.sh`'s header names its values), `APP`
set to the app's id and `APP_DEFINITION` to the app's definition file, then the platform
configuration (`$CONFIG`) and the tunnel as the README has them. The app's origin is its
definition's `host`:

```bash
ORIGIN="https://$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["host"])' "$APP_DEFINITION")"
```

## 1. Note the releases the app serves

The entry comes back at the same release, and each fragment of a shell at its own. Once the entry is
out of the registry `spactl` can no longer read them from it, so note them all now. The same
commands serve an app with no fragments.

```bash
BUCKET="$(python3 -I tools/scripts/cell_documents.py field $SPA_OUTPUTS_FILE bucket "$AWS_REGION")"
aws s3api get-object --region "$AWS_REGION" --bucket "$BUCKET" --key registry/registry.json "$RUN/registry.json" > /dev/null
RELEASE="$(python3 -I -c 'import json,sys; print(next(a["release"] for a in json.load(open(sys.argv[1]))["apps"] if a["appId"]==sys.argv[2]))' "$RUN/registry.json" "$APP")"
FRAGMENTS="$(python3 -I -c 'import json,sys; print(",".join(f["fragmentId"]+"="+f["release"] for a in json.load(open(sys.argv[1]))["apps"] if a["appId"]==sys.argv[2] for f in a.get("fragments", [])))' "$RUN/registry.json" "$APP")"
FRAGMENT_RELEASE=()
if [ -n "$FRAGMENTS" ]; then FRAGMENT_RELEASE=(--fragment-release "$FRAGMENTS"); fi
echo "$APP serves release $RELEASE, fragments: ${FRAGMENTS:-none}"
```

If the app is the registry's only one, step 2 leaves an empty registry. That is a valid document and
the running gateway takes it, but a task that starts while it is live never becomes ready
(`deploy.sh`'s refusal, `contracts/README.md`), so deploy nothing until step 4 is done.

## 2. Remove the entry

```bash
spactl app remove "$APP" --outputs "$SPA_OUTPUTS_FILE" --config "$CONFIG"
```

It prints `Applied revision N` and `Removed $APP.`

## 3. Wait until the gateway has swapped to it and purged

```bash
spactl wait --url $ORIGIN --revision N
```

`/readyz` answers on any host, the removed one included (`contracts/pipeline.md`). **Do not skip
this wait.** The purge happens when the gateway swaps from a snapshot that holds the app to one that
does not. If the entry came back before the gateway polled, it would see the same entry before and
after, and purge nothing.

On a cell of more than one task, each task swaps and purges on its own poll, and one that still
holds the entry can open new sessions. Wait for all of them, by their ids:

```bash
INSTANCES="$(aws ecs list-tasks --region "$AWS_REGION" --cluster "$CLUSTER" --service-name "$SERVICE" \
  --desired-status RUNNING --query 'taskArns[].[@]' --output text | sed 's|.*/||' | paste -sd, -)"
spactl wait --url $ORIGIN --revision N --instances "$INSTANCES"
```

Then read what each task's purge did, in the gateway's log through the redaction:

```bash
tools/scripts/logs.sh --since 10m --container gateway | grep -F "app $APP (removed)"
```

Each line names the task in its stream, `gateway/gateway/<task id>`, and the revision the task
swapped to, which a retry's line repeats. Read the lines at revision N or later, and for each task
go by its last one:

- `Evicted the cached options and purged the sessions of app ... (removed)`: that task's purge
  completed, at the first attempt or a later one, whatever lines came before. That task needs
  nothing more. On `dynamodb` it can still miss a session created in the last second before it ran,
  because the index it reads lags the table; the count under "If a purge did not complete" shows
  whether one is left.
- `... but its sessions could not be purged` (an error): one attempt failed, and sessions may be
  left. It is not final. The task tries again by itself while the entry is out, first after 5
  seconds, then doubling the wait up to a minute, until an attempt completes, and each failure logs
  this line again. Leave the entry out and read again after a minute or two. If the line keeps
  coming, the session store is still failing: once it recovers the next attempt, about a minute away
  at most, completes the purge, or finish it by hand as below.
- `The purge of the sessions of app ... (removed) ... was not completed and is not tried again` (an
  error): the retries have ended, sessions may be left, and no completed line will follow from this
  purge. The line ends with the cause:
  - `the app is in the registry, ...`: the entry came back before the purge completed, and the
    sessions that were left work again. Start again at step 2, with the releases step 1 noted, and
    read the lines at the new revision.
  - `the gateway is stopping`: the task stopped first. On `dynamodb`, finish the purge as below. On
    `memory` the sessions went with the task: once it has stopped, that stands in for its completed
    line, and there is nothing to finish.
- **No line for a task**: that task has not reported a purge. It does not show that there was nothing
  to end, since a purge that finds no session logs its line too. The purge runs after the swap that
  `/readyz` reports, so it may still be running, or its line may not have arrived: read again after
  a minute, with a longer `--since` if step 2 was more than ten minutes ago. If there is still none,
  the task did not purge: one that started after the entry went purges nothing, and a task can stop
  before its purge ends. Treat it as a purge that did not complete.

**Do not put the entry back until every task has logged a completed purge.** Putting it back ends
the retries, and any session that is left works again. If a task's purge keeps failing or has ended
without completing, or a task still has no line, finish it as below first.

### If a purge did not complete

This is for a purge the gateway will not complete by itself, or one you will not wait for. The
remedy depends on where the cell keeps its sessions:

```bash
python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["Session"]["Store"])' "$CONFIG"
```

**`memory`**: the sessions are in the task's memory, and a gateway deployment ends them, with every
other app's ([deploy.md](deploy.md)). Deploy with the entry still out. When `deploy.sh` exits 0, or
exits 1 on its final tag alone (deploy.md, "If it fails"), the task that held the sessions is gone:
that stands in for the purge line, and the new task logs none. Build `$CONFIG` again
([README.md](README.md)), then go to step 4.

The exception is an app that was the registry's only one, since `deploy.sh` refuses an empty
registry. There, do step 4 first and deploy straight after it. The sessions that were left work
until the deployment ends.

**`dynamodb`**: the sessions are in the session table, and a deployment ends none of them. Delete
the app's records from the table by hand, with the entry still out and every task past the wait
above. It needs `dynamodb:Query` on the table's `appId` index and `dynamodb:DeleteItem` on the
table:

```bash
SESSION_TABLE="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["Session"]["TableName"])' "$CONFIG")"
list_sessions() {
  aws dynamodb query --region "$AWS_REGION" --table-name "$SESSION_TABLE" --index-name appId \
    --key-condition-expression 'appId = :app' --expression-attribute-values "{\":app\": {\"S\": \"$APP\"}}" \
    --query 'Items[].[pk.S]' --output text > "$RUN/sessions.txt" &&
    echo "$(grep -c . "$RUN/sessions.txt") session records of $APP left"
}
list_sessions
xargs -P 8 -I PK aws dynamodb delete-item --region "$AWS_REGION" --table-name "$SESSION_TABLE" \
  --key '{"pk": {"S": "PK"}}' < "$RUN/sessions.txt"
list_sessions
```

The index lags the table by a moment, so repeat the last two commands until `list_sessions` prints
`0 session records` twice, a minute apart. That stands in for the purge line: go to step 4. If it
prints an error and no count, the table was not read, and nothing is known about what is left.
A task that was still retrying when you put the entry back logs `was not completed and is not tried
again`, because the app is in the registry. After those two counts of 0 that is expected, and asks
nothing of you.

Do not put the entry back and remove it again to get another purge: the sessions that were left work
for as long as the entry is back.

## 4. Put the entry back

```bash
spactl app add "$APP_DEFINITION" --release "$RELEASE" "${FRAGMENT_RELEASE[@]}" --outputs "$SPA_OUTPUTS_FILE" --config "$CONFIG"
spactl wait --url $ORIGIN --revision M
```

`M` is the revision `app add` printed; on a cell of more than one task, wait with `--instances` as
in step 3. For a shell, `app add` needs every fragment's release, which step 1 noted, and refuses
the entry without them; for an app with no fragments step 1 left that option out. The entry is
rebuilt from the app definition and the infrastructure outputs, as the scripts build it, so it is
the entry that went. The app serves again, and every user signs in afresh.

## What this does not do

- **It revokes nothing at the provider.** The purge deletes the gateway's session records, and with
  them the only copy of each refresh token. A user's logout (`POST /bff/logout`) attempts a
  revocation (`contracts/http-contract.md`); the purge does not. A refresh token that had leaked out
  of the gateway would stay valid at the provider until it expires, but a refresh with this
  confidential client also needs its secret. If the secret may have leaked too, rotate it as well
  ([secret-rotation.md](secret-rotation.md)).
- **It does not end the user's session at the provider.** A logout redirects through the provider's
  logout (`contracts/http-contract.md`); the purge does not, so a user whose sign-in session at the
  provider is still live may sign in again without a password. What it ends is every session the
  gateway holds for the app, so every one of its gateway cookies, a stolen one included, now names a
  session that is gone (the cookie carries only a key into the session store).
- **It is not per user.** Ending one user's sessions needs a session index by subject, which is
  Phase 2's (ADR-0028).
