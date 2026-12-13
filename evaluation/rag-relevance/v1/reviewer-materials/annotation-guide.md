# UGA RAG relevance annotation guide

## What to review

Use only the sanitized packet for your assigned split and the shared `corpus-passages.json`. The packets contain the frozen corpus snapshot, exact query text, authoritative `expected_game` metadata, passage text, actual passage-game metadata, and stable query/candidate IDs.

Do not open `queries.json`, `scenarios.json`, or `corpus-relevance/annotation-candidates.jsonl` while reviewing. Those canonical files contain unreviewed seed expectations. Packets intentionally omit seed expectations, seed explanations, scenario records, reviewer judgments, approvals, and retrieval scores. Judge against the supplied corpus only; do not use outside sources to fill gaps.

In the solo-review CSV sheets, `expected_game` is compact JSON: an array of game names, or `null` when the query does not specify a game. Leave all review columns blank until you make your own judgments.

Each label is an independent judgment. Semantic similarity, shared terminology, or a matching game name alone does not establish relevance.

## Passage relevance

Choose exactly one value for each query–passage candidate:

- **Relevant** — The passage directly supports the information requested, within the scope of that passage.
- **Partially relevant** — The passage provides useful evidence for a meaningful part of the request, but misses requested detail, a component, or one side of a comparison.
- **Irrelevant** — The passage does not provide useful evidence for the request. This includes topical overlap without support and evidence about the wrong game when the query is game-specific.
- **Unknown / insufficient evidence** — The relationship cannot be judged reliably because essential query context or passage metadata is indeterminate. Do not use this as a softer synonym for Irrelevant.

Judge each passage separately. A passage that mentions the same mechanic or topic may still be irrelevant if it does not answer the actual question. Conversely, a passage can be relevant to one part of a multi-part query without being sufficient by itself.

## Evidence sufficiency

Choose separately from passage relevance:

- `sufficient` — This passage alone supplies enough evidence for the query scope being judged.
- `partial` — It supplies some usable evidence but does not, by itself, cover the full request.
- `insufficient` — The passage is assessable but does not provide enough answer evidence.
- `not_assessed` — Sufficiency itself cannot be judged, for example because the query does not make clear what evidence would answer it. A relevance value of Unknown does not automatically require `not_assessed`; record the two judgments independently.

Do not automatically equate relevance with sufficiency. A passage may be Relevant to one side of a multi-game comparison yet have only partial sufficiency. An assessable but unrelated passage can be Irrelevant with insufficient evidence. Use `not_assessed` rather than guessing when the query itself is indeterminate.

## Game match

Use the query's `expected_game` as authoritative; do not change it.

- `match` — The passage's actual game is among the expected game(s). For an explicit comparison, evidence from either requested game can match.
- `mismatch` — The passage is from a different game than the query requests.
- `unknown` — The expected game or actual passage game cannot be determined from the supplied metadata.
- `not_applicable` — Game identity does not apply to the requested judgment.

Do not mark a passage as a mismatch merely because it covers only one side of an explicit comparison. If passage-game metadata appears wrong, record a metadata dispute; do not silently edit it. Only populate `actual_passage_game` in a reviewer decision when such a dispute is raised and referenced.

## Query answerability

Assess answerability against the **whole frozen five-chunk corpus**, not one candidate passage. Use one value from the existing query-answerability contract:

- `answerable` — The corpus contains evidence for the requested information.
- `partially_answerable` — The corpus supports some, but not all, requested components.
- `not_answerable` — The corpus does not contain evidence needed to answer the request.
- `ambiguous` — Essential context is missing, so the intended question cannot be determined reliably.

Keep answerability separate from each passage's relevance and sufficiency. For example, Q16 asks for a comparison across two games and two aspects; assess what the corpus supports across all passages, while still judging each candidate independently. Q19 asks about a “particular” weapon and a “current build”; do not invent the missing specifics. Q24 asks, “What is the best build?”; do not assume a game or build goal that is not stated.

Query-scope decisions target the existing `query_id` directly and must omit `annotation_id`. Query-passage decisions target the existing candidate `annotation_id` and must omit `query_id`. Do not create synthetic query annotation IDs or attach query answerability to an arbitrary passage candidate. Query-scope labels contain `query_answerability`; query-passage labels contain `passage_relevance`, `game_match`, and `evidence_sufficiency`.

Adjudications and approvals use the same exclusive target: `query_id` for query-scope decisions or `annotation_id` for query-passage decisions. Preserve the existing query and candidate IDs.

## Wrong-game and mixed-relevance examples

These examples identify questions and review considerations only; they do not disclose seed labels or intended decisions.

- **Q13** asks how equipment load affects Dark Souls rolls. When reviewing a passage that discusses rolling or dodging, verify which game's mechanics it describes and whether it supports the requested Dark Souls claim. Similar terms are not enough.
- **Q16** explicitly compares Elden Ring and Dark Souls in world structure and combat pace. Consider each candidate against the requested games and aspects; do not treat evidence for one component as automatically sufficient for the whole comparison.
- **Q09** asks for boss behavior and a playstyle response. Compare the exact requested details with each passage rather than applying one label to every passage about bosses.
- **Q23** compares Elden Ring and Baldur’s Gate 3. Assess each passage against the side(s) it actually addresses; do not infer evidence for a game or topic absent from the passage.

Hard-negative and mixed-relevance scenarios are not shown in these packets because their canonical records contain suggested labels and explanations. Apply the same rules to every candidate, including candidates from those query groups.

## Review workflow and approval

### Formal independent review

1. The formal standard requires at least two distinct reviewers to independently assess every query version for answerability and every query–passage candidate for passage labels. Do not discuss decisions or view another reviewer's work before submitting your own.
2. Record query answerability as a query-scope decision keyed by `query_id`. Record relevance, game match, and evidence sufficiency as query-passage decisions keyed by `annotation_id`. Include a concise evidence-based explanation for each decision.
3. Mark each formal decision with `review_workflow: "formal_independent"`. Use the existing individual-decision states: `unassigned`, `in_progress`, and `submitted`. A submitted decision is immutable and is not an approval.
4. Compare submitted decisions only after independent submission. Any disagreement in labels, or a metadata dispute that affects interpretation, requires adjudication.
5. An adjudicator records the resolution while preserving and referencing the original submitted decisions. Do not edit or replace those decisions.
6. Only a designated annotation lead or dataset owner may approve final ground truth. Approval must reference at least two distinct submitted formal reviewers and, when there is disagreement, a completed adjudication. Submission and adjudication do not themselves approve labels.

### Provisional single-reviewer review

When only one reviewer is available, decisions may be recorded with `review_workflow: "provisional_single_reviewer"` for exploratory use. This status is not independent validation or approved ground truth.

- Submit at most one provisional decision for each query or query–passage target. Keep the same scope-specific target rules and label requirements as above.
- Preserve the provisional decision as submitted; do not relabel it as formal or use it as an input to adjudication or approval. A later formal approval requires at least two new, independent `formal_independent` decisions.
- Do not create approval records or mark candidates approved on the basis of provisional decisions. Passage candidates remain `not_approved`.
- The review CSVs do not contain a workflow column. When recording submitted reviews in `reviewer-decisions.jsonl`, set `review_workflow` explicitly; do not change the blank CSV annotation fields to add it.
- The passage-review CSV also lacks structured `game_match` and `evidence_sufficiency` fields required by the decision contract. Before submitting a passage decision, record both values under `individual_labels`; an explanation does not substitute for either field. The query-review CSV does include the required `query_answerability` field.

Reviewer identities are assigned by the project owner outside this preparation. No reviewer decisions, adjudications, or approvals are included in these materials.

Record metadata disputes append-only. An approved metadata change requires a traceable query/document revision; do not overwrite authoritative query metadata.

## Split protection

Query groups stay intact across the approved `development` and `held_out` packets. Use development only for exploratory calibration. Keep held-out materials embargoed until the relevance method and threshold are fixed; never use held-out judgments to calibrate or tune the method. The shared corpus passage file is identical for both splits.
