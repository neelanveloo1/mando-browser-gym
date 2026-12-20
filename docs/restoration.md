# Comparing runs on a shared Workday tenant

The gym can verify only the records it tracks through Workday Web Services using your account’s permissions. Use a separate test tenant for changes that could trigger a business process, run an integration, send notifications, affect payroll, or update other records.

[Snapshot and diff](../records.mjs) · [Write tracking and final checks](../reset.mjs) · [Undo](../rollback.ts) · [Dependency ordering](../restoration.ts)

## What counts as restored

1. The hosted coordinator takes an exclusive tenant reservation. It returns earlier collection names for the task and unresolved collections across all tasks. New collections are added when the agent checkpoints them or attempts a supported write. Two reads of each baseline must agree.
2. The runner verifies page coverage, counts, IDs and lossless record data. A snapshot is detached from transport responses. It hashes sorted WIDs and canonical object keys, preserving array order, then hashes the sorted collection names with their digests. A previously pinned collection must reproduce its digest.
3. A forward Put requires a uniquely resolved target or an explicit scalar add-only flag. For updates, the runner validates the original against the inverse schema before submission. It checks the reservation after consent, checks for drift and requires the returned WID and independent observed collection to match the intended edit. The API journal records the operation, phase, target digest where known, collection digests and status. Browser inputs remain in the step history.
4. Cleanup checks receipts against the final observed records. It restores referenced originals before dependent edits and orders new records for dependent-first browser removal. This uses explicit WID links only. Cycles and ambiguous identities stop automated cleanup. Each inverse requires a matching response identity and fresh readback. Repeated cleanup calls share a single result, including failed submissions.
5. Two final sweeps compare tracked collections to the starting digests. The coordinator clears the complete set of current dirty pins in a single conditional statement. The runner labels successful readback **verified** for those records. A possible browser edit or late discovery needs independent review. A **reviewed** result can include verified collection digests alongside operator-confirmed browser activity. Check the journal, scope and final digest. **Unobserved** means there was no collection-level proof.

A schema-compatible Put can still have downstream business effects. Known irreversible operation verbs are rejected in comparison mode. Other unsupported writes require a specific one-use checkpoint and human review. No automated inverse exists for arbitrary browser actions. Workday provides no cross-collection transaction through this adapter. Another user can change a record between checks or just before the gym saves an update. The gym may miss changes that take effect later or that your account can’t see.

For a partial update the runner compares the full readback with the submitted values. It accepts omitted nested fields only when they are absent from the replaced structure or match the original snapshot. Lists and references are compared as whole values. Any other difference blocks the reset.

When the schema defines `Effective_Date` as a date, the runner accepts an explicit update date only if the original record shows that same date. A field with the same name that contains a list of reporting options follows the normal list rules. Restoring the current version would leave the other version in place. This check does not cover every possible form of effective dating or inspect the full event history.

## Browser changes

In reset mode the [agent instructions](../agents.mjs) require a fresh `workday.checkpoint({ before, restore })` before each browser edit. The agent records the original screen and describes how to reverse the change. A separate `workday.checkpoint({ read: 'Get_…' })` can capture a corresponding API collection. A snapshot taken after a possible edit establishes only the first observed value.

The runner checks common commit labels, including **OK**, when clicking or activating the focused control by keyboard. The active dialog’s controls, title and Workday’s report labels distinguish report **OK** from edit **OK**. Unrecognized OK buttons require a checkpoint. Labels are a heuristic. Custom actions, translations and implicit saves can escape detection.

Search and report navigation retain the crash-recovery pin. They can finish automatically after successful readbacks. An ambiguous input, browser checkpoint or late discovery requires review even if the agent later navigates away.

Browser edits and creations can require a metered cleanup pass by the same model in a fresh conversation. OpenAI cleanup receives the live screenshot and written checkpoint values. Original screens remain available in the replay. Keep the tab open. Review each proposed input against the original state. If cleanup is blocked, inspect Workday before starting another attempt. Replay controls never undo a write.

## Interrupted runs

Apply the hosted migrations through [0006](../site/drizzle/0006_pending_changes.sql). End old browser sessions and refresh open tabs before starting new runs.

**Keep changes** rechecks the reservation before browser input and API writes. Before a possible edit it records a marker containing the tenant and attempt digests, channel, step number and time. A normal finish clears the marker. If the run stops after a possible edit or loses its reservation, further edits and new ordinary runs on that tenant are blocked once the reservation ends. Other active sessions can still finish previously dispatched requests.

Choose **Reset after run** to review interrupted changes before a new task starts. Check the Workday audit history, pending processes and the previous replay. Correct unintended changes first. Confirmation clears the interruption warning and lets the new task proceed. It does not undo the previous run.

**Reset after run** uses exclusive access. Each claimed scope is bound to its runner and attempt. A release, crash or expired session leaves unresolved pins in the database. Ordinary runs are blocked while those pins exist. Only a fresh comparison can reconcile them.

Before confirming the reset, review the previous run, check the audit history in Workday, and look for pending business process events. Resolve any remaining changes, including edits made in the browser. If full inspection is impossible, keep the environment quarantined and use a fresh tenant. A reviewer confirmation alone cannot override a mismatched API digest. Retrying a comparison never replays archived writes.

The hosted coordinator stores operation names, digests and interruption markers. Undo payloads stay in the runner. A lost VM may require manual repair. The local development coordinator uses in-memory SQLite and loses reservations and pins if that coordinator process exits. Use it for isolated testing only.

## Test on unseen tasks

1. **Freeze the runner first.** Record the Git commit, model versions, and runner hash in a dated test plan. Run `node evidence/compare.mjs local` for local sessions or `npm run build` followed by `node evidence/compare.mjs hosted` for the staged hosted runner. Keep the original hash throughout the test.
2. **Have a Workday admin select new tasks** across unrelated functional areas after the freeze. Keep them out of development. Record the exact requests, expected business outcomes, allowed changes, approval rules, number of attempts, and stopping conditions before the first run. Grade the result independently of the path the model chooses.
3. **Run each model under the same conditions.** Rotate model order across tasks. Match tenant data, user permissions, OAuth access, starting screen, and reset mode. Earlier runs can teach the gym which records to check before the next agent starts. The agent never sees this list. Check `reset.preflight` and verify the relevant records independently before and after every attempt. Use a fresh isolated tenant copy if restoration is uncertain.
4. **Keep every attempt**, including failed starts, approvals, and manual recovery. If a result leads to a code or prompt change, move that task into the development set. Freeze again and use a new task for independent testing. Rewording the same task does not make it unseen.
5. **Compare private exports** for one task at a time with `node evidence/compare.mjs "$PINNED_HASH" /private/task/*.json`. The command returns a nonzero status for mismatched builds, duplicate runs, different tasks or tenants, and conditions that need review. Review warnings without dropping failed runs. Have an admin check the result against the original requirements before showing them the provider or cost.

The hash covers the runner files, schema, and dependency manifest. Hosted and local packaging differ. It cannot attest to the browser image, coordinator, account permissions, task selection, or provider internals. The command checks recorded conditions only. It never grades business correctness or contacts Workday.

## Offline verification

Run `node --test test/reset.test.mjs test/reset-worker.test.mjs test/runner.test.mjs`. Tests exercise simulated Workday responses and the actual coordinator with in-memory SQLite. They cover edited and created records, malformed snapshots, approval races, conflicting receipts, evidence drift, dependency ordering, interruption, stale owners, cross-tenant collisions and atomic recovery. No Workday credentials are needed.
