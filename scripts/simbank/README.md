# SimBank local matching

The adapter runs the licensed, fictional SimBank package's offline search and matching programs. It returns read-only assessment evidence. The R4 lead workflow and marketing storage are separate.

Use Node.js 24 and Python 3.9 or newer. Pass an authorized local SimBank FINAL directory. Its catalog and CURRENT entry select the release and pin its manifest. The adapter supports Schema 3.1.0 and verifies the hashes of the files it consumes. Use a trusted owner-provided package root. This is a consistency check against the published manifest and metadata.

From the Git worktree, prepare an owner-authorized request under the ignored `tmp/B02-05-SIMBANK-01/` directory, then run:

```sh
node scripts/simbank/adapter.cjs --kb "$SIMBANK_FINAL" --request "$PRIVATE_REQUEST_FILE"
```

The request has `intel_id`, `dataset_sha256`, `event_date` (calendar date or null), `query`, and `payload`. Build `payload` against the release's match-input schema. Use a single subject, project, transaction and purpose in `scope`, set `as_of` to the assessment date, and leave financing preference `unconfirmed`. For historical reporting, use `asserted`, `conflict` or `unknown`. Use the archive's publication date for `observed_at`. Cite `intel:<id>#title`, `#summary` or `#detail:p1` and subsequent numbered fact paragraphs. The adapter checks these anchors against the admitted record. Provide null as the value of unknown observations. The caller is responsible for linking each assertion to the supporting passage.

Each invocation creates a private run directory with the input, assessment context, and raw search, match and grouping responses. A completed run also writes `result.json` with release and file fingerprints, the source record, and selected knowledge citations. Each Python process is time and size bounded. The launcher restricts reads to declared files and local Python runtime libraries, with bytecode emission, writes and network disabled. On macOS it also uses the system sandbox. The adapter validates the offline subset of Draft 2020-12 used by the package schemas and stops on unsupported keywords.

Treat retrieval hits as search leads. The matcher controls candidate status, evidence requirements and rule trace. A grouped cash-debt item represents a single scope to assess across its alternatives. Research-only candidates, partner consultations and conditional handoffs have distinct meanings. The retrospective assessment uses the current package rules for an archived event.

To prepare local marketing, pass the approved historical `result.json` paths as repeated `--result` arguments to `node scripts/simbank/project-marketing.cjs`. The projector cross-checks the accompanying input, raw matches and opportunity units and binds the result to the current archive. It writes the ignored `active-marketing.js` module and preserves an existing populated module. The Mini Program reads the projection locally at launch. Follow-up actions last for the current session.

The adapter tests create an independent synthetic package and need no private KB or historical dataset.

```sh
node --test tests/simbank/adapter.test.cjs
```
