#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const root = __dirname;
const backend = path.resolve(root, "..", "..", "..", "backend");
process.chdir(backend);
require(require.resolve("ts-node/register", { paths: [backend] }));
const { normalizeText } = require(path.join(backend, "src/rag/processors/normalizer.ts"));
const { chunkText } = require(path.join(backend, "src/rag/chunkers/chunker.ts"));

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(root, name), "utf8"));
}

function readJsonl(name) {
  const content = fs.readFileSync(path.join(root, name), "utf8");
  if (!content.trim()) return [];
  return content.trimEnd().split(/\r?\n/).map((line, index) => {
    try {
      return JSON.parse(line);
    } catch (error) {
      throw new Error(`${name}:${index + 1} is invalid JSON: ${error.message}`);
    }
  });
}

function unique(records, key, description) {
  const values = records.map((record) => record[key]);
  assert.equal(new Set(values).size, values.length, `${description} must be unique`);
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex").toUpperCase();
}

function wordCount(value) {
  return value.split(/\s+/).filter(Boolean).length;
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
  }
  return value;
}

function validateReviewWorkflow(decisions, disputes, adjudications, approvals, candidates, queryById, docById) {
  const candidateById = new Map(candidates.map((candidate) => [candidate.annotation_id, candidate]));
  unique(decisions, "decision_id", "reviewer decision IDs");
  unique(disputes, "dispute_id", "metadata dispute IDs");
  unique(adjudications, "adjudication_id", "adjudication IDs");
  unique(approvals, "approval_id", "approval IDs");
  const decisionById = new Map(decisions.map((decision) => [decision.decision_id, decision]));
  const disputeById = new Map(disputes.map((dispute) => [dispute.dispute_id, dispute]));
  const adjudicationById = new Map(adjudications.map((record) => [record.adjudication_id, record]));
  const allowedDecisionStates = new Set(["unassigned", "in_progress", "submitted"]);
  const relevanceValues = new Set(["Relevant", "Partially relevant", "Irrelevant", "Unknown / insufficient evidence"]);
  const answerabilityValues = new Set(["answerable", "partially_answerable", "not_answerable", "ambiguous"]);
  const reviewWorkflows = new Set(["formal_independent", "provisional_single_reviewer"]);
  const provisionalTargets = new Set();

  for (const decision of decisions) {
    assert(allowedDecisionStates.has(decision.decision_status), `Invalid reviewer decision state: ${decision.decision_status}`);
    assert(reviewWorkflows.has(decision.review_workflow), `Invalid or missing reviewer workflow: ${decision.review_workflow}`);
    assert(!Object.prototype.hasOwnProperty.call(decision, "expected_game"), "Reviewer decisions cannot override expected_game");
    assert(["query", "query_passage"].includes(decision.decision_scope), "Invalid reviewer decision scope");
    if (decision.decision_scope === "query") {
      assert(queryById.has(decision.query_id), `Query-scope decision ${decision.decision_id} references an unknown query`);
      assert(!Object.prototype.hasOwnProperty.call(decision, "annotation_id"),
        "Query-scope decisions must target query_id directly and omit annotation_id");
      if (decision.individual_labels) {
        assert(!Object.prototype.hasOwnProperty.call(decision.individual_labels, "passage_relevance")
          && !Object.prototype.hasOwnProperty.call(decision.individual_labels, "game_match")
          && !Object.prototype.hasOwnProperty.call(decision.individual_labels, "evidence_sufficiency"),
        "Query-scope decisions cannot contain passage-level labels");
        if (decision.individual_labels.query_answerability !== undefined) {
          assert(answerabilityValues.has(decision.individual_labels.query_answerability),
            "Query-scope decision has an invalid query_answerability label");
        }
      }
    } else {
      assert(candidateById.has(decision.annotation_id), `Passage-scope decision ${decision.decision_id} references an unknown candidate`);
      assert(!Object.prototype.hasOwnProperty.call(decision, "query_id"),
        "Query-passage decisions must target annotation_id and omit query_id");
      if (decision.individual_labels) {
        assert(!Object.prototype.hasOwnProperty.call(decision.individual_labels, "query_answerability"),
          "Query-passage decisions cannot contain query-level answerability");
      }
    }
    if (decision.review_workflow === "provisional_single_reviewer") {
      const targetId = decision.decision_scope === "query" ? decision.query_id : decision.annotation_id;
      const targetKey = `${decision.decision_scope}|${targetId}`;
      assert(!provisionalTargets.has(targetKey), "Only one provisional single-reviewer decision is allowed per target");
      provisionalTargets.add(targetKey);
    }
    if (decision.metadata_dispute_id !== null && decision.metadata_dispute_id !== undefined) {
      assert(disputeById.has(decision.metadata_dispute_id), "Reviewer decision references an unknown metadata dispute");
    }
    const disputedGame = decision.individual_labels && decision.individual_labels.actual_passage_game;
    if (disputedGame !== null && disputedGame !== undefined) {
      assert.equal(decision.decision_scope, "query_passage", "Passage-game metadata disputes require query-passage scope");
      assert(decision.metadata_dispute_id && disputeById.has(decision.metadata_dispute_id),
        "actual_passage_game may be recorded only alongside a metadata dispute");
    }
    if (decision.decision_status === "submitted") {
      assert(decision.reviewer_id && decision.annotation_timestamp, "Submitted decisions need reviewer ID and timestamp");
      assert(decision.individual_labels && decision.explanation, "Submitted decisions need labels and explanation");
      if (decision.decision_scope === "query") {
        assert(answerabilityValues.has(decision.individual_labels.query_answerability),
          "Query-scope decision needs a valid query_answerability label");
      } else {
        assert(relevanceValues.has(decision.individual_labels.passage_relevance), "Passage-scope decision needs a valid passage_relevance label");
        assert(["match", "mismatch", "not_applicable", "unknown"].includes(decision.individual_labels.game_match), "Passage-scope decision needs a valid game_match label");
        assert(["sufficient", "partial", "insufficient", "not_assessed"].includes(decision.individual_labels.evidence_sufficiency), "Passage-scope decision needs a valid evidence_sufficiency label");
      }
    }
  }

  for (const dispute of disputes) {
    assert(["query", "source_document"].includes(dispute.target_type), "Invalid metadata dispute target type");
    assert(dispute.target_type === "query" ? queryById.has(dispute.target_id) : docById.has(dispute.target_id),
      `Metadata dispute ${dispute.dispute_id} references an unknown target`);
    assert(dispute.field && dispute.status && dispute.explanation, "Metadata dispute needs field, status, and explanation");
  }

  for (const adjudication of adjudications) {
    const isQueryTarget = Object.prototype.hasOwnProperty.call(adjudication, "query_id");
    const isPassageTarget = Object.prototype.hasOwnProperty.call(adjudication, "annotation_id");
    assert(isQueryTarget !== isPassageTarget, "Adjudication must have exactly one query_id or annotation_id target");
    const targetScope = isQueryTarget ? "query" : "query_passage";
    if (isQueryTarget) {
      assert(queryById.has(adjudication.query_id), `Adjudication ${adjudication.adjudication_id} references an unknown query`);
    } else {
      assert(candidateById.has(adjudication.annotation_id), `Adjudication ${adjudication.adjudication_id} references an unknown candidate`);
    }
    const adjudicatedReviewerIds = new Set();
    unique((adjudication.source_decision_ids || []).map((id) => ({ id })), "id", "adjudication source decision IDs");
    for (const id of adjudication.source_decision_ids || []) {
      assert(decisionById.has(id), `Adjudication references unknown reviewer decision ${id}`);
      const decision = decisionById.get(id);
      assert.equal(decision.decision_scope, targetScope, "Adjudication decisions must share its target scope");
      assert.equal(isQueryTarget ? decision.query_id : decision.annotation_id,
        isQueryTarget ? adjudication.query_id : adjudication.annotation_id,
        "Adjudication decisions must have the same target");
      assert.equal(decision.decision_status, "submitted", "Adjudication must preserve and reference submitted reviewer decisions");
      assert.equal(decision.review_workflow, "formal_independent", "Adjudication cannot use provisional single-reviewer decisions");
      adjudicatedReviewerIds.add(decision.reviewer_id);
    }
    if (adjudication.status === "completed") {
      assert(adjudicatedReviewerIds.size >= 2, "Completed adjudication requires at least two independent reviewer decisions");
      assert(adjudication.adjudicator_id && adjudication.adjudication_timestamp && adjudication.final_labels && adjudication.rationale,
        "Completed adjudication must be traceable and contain final labels");
      if (targetScope === "query") {
        assert(answerabilityValues.has(adjudication.final_labels.query_answerability),
          "Query adjudication requires a valid query_answerability label");
        assert(!Object.prototype.hasOwnProperty.call(adjudication.final_labels, "passage_relevance"),
          "Query adjudication cannot contain passage-level labels");
      } else {
        assert(relevanceValues.has(adjudication.final_labels.passage_relevance),
          "Passage adjudication requires a valid passage_relevance label");
        assert(["match", "mismatch", "not_applicable", "unknown"].includes(adjudication.final_labels.game_match),
          "Passage adjudication requires a valid game_match label");
        assert(["sufficient", "partial", "insufficient", "not_assessed"].includes(adjudication.final_labels.evidence_sufficiency),
          "Passage adjudication requires a valid evidence_sufficiency label");
        assert(!Object.prototype.hasOwnProperty.call(adjudication.final_labels, "query_answerability"),
          "Passage adjudication cannot contain query-level answerability");
      }
    }
  }

  for (const approval of approvals) {
    assert.equal(approval.approval_status, "approved", "Approval records must represent explicit approval");
    const isQueryTarget = Object.prototype.hasOwnProperty.call(approval, "query_id");
    const isPassageTarget = Object.prototype.hasOwnProperty.call(approval, "annotation_id");
    assert(isQueryTarget !== isPassageTarget, "Approval must have exactly one query_id or annotation_id target");
    const targetScope = isQueryTarget ? "query" : "query_passage";
    if (isQueryTarget) {
      assert(queryById.has(approval.query_id), `Approval ${approval.approval_id} references an unknown query`);
    } else {
      assert(candidateById.has(approval.annotation_id), `Approval ${approval.approval_id} references an unknown candidate`);
    }
    assert(approval.approver_id && ["annotation_lead", "dataset_owner"].includes(approval.approver_role),
      "Approval requires a designated annotation lead or dataset owner");
    assert(approval.approved_at && approval.rationale, "Approval requires timestamp and rationale");
    unique((approval.approved_decision_ids || []).map((id) => ({ id })), "id", "approval decision IDs");
    const referenced = (approval.approved_decision_ids || []).map((id) => {
      assert(decisionById.has(id), `Approval references unknown reviewer decision ${id}`);
      const decision = decisionById.get(id);
      assert.equal(decision.decision_scope, targetScope, "Approval decisions must share its target scope");
      assert.equal(isQueryTarget ? decision.query_id : decision.annotation_id,
        isQueryTarget ? approval.query_id : approval.annotation_id,
        "Approval decisions must have the same target");
      assert.equal(decision.decision_status, "submitted", "Only submitted independent decisions can support approval");
      assert.equal(decision.review_workflow, "formal_independent", "Only formal independent decisions can support approval");
      return decision;
    });
    assert(referenced.length >= 2, "At least two independent submitted reviewer decisions are required before approval");
    assert(referenced.every((decision) => decision.reviewer_id), "Every approving decision needs a reviewer ID");
    assert(referenced.every((decision, index) => referenced.findIndex((other) => other.reviewer_id === decision.reviewer_id) === index),
      "Approving decisions must have distinct reviewer IDs");
    const distinctJudgments = new Set(referenced.map((decision) => JSON.stringify(canonicalize(decision.individual_labels))));
    if (distinctJudgments.size > 1) {
      const adjudication = adjudicationById.get(approval.adjudication_id);
      assert(adjudication
        && (isQueryTarget ? adjudication.query_id === approval.query_id : adjudication.annotation_id === approval.annotation_id)
        && adjudication.status === "completed",
        "Disagreement requires a completed adjudication before approval");
      for (const decision of referenced) {
        assert(adjudication.source_decision_ids.includes(decision.decision_id),
          "Adjudication must reference every independent decision considered for approval");
      }
    }
  }
}

function validate() {
  const snapshot = readJson("corpus-snapshot.json");
  const sourceManifest = readJson("source-documents.json");
  const queryDataset = readJson("queries.json");
  const scenarioDataset = readJson("scenarios.json");
  const schemaCatalog = readJson("schemas.json");
  const chunks = readJsonl("chunks.jsonl");
  const candidates = readJsonl("corpus-relevance/annotation-candidates.jsonl");
  const decisions = readJsonl("corpus-relevance/reviewer-decisions.jsonl");
  const disputes = readJsonl("corpus-relevance/metadata-disputes.jsonl");
  const adjudications = readJsonl("corpus-relevance/adjudications.jsonl");
  const approvals = readJsonl("corpus-relevance/approvals.jsonl");
  const retrievalRuns = readJsonl("retrieval-evaluation/retrieval-runs.jsonl");
  const outcomes = readJsonl("retrieval-evaluation/query-outcomes.jsonl");
  const results = readJsonl("retrieval-evaluation/retrieval-results.jsonl");

  assert.equal(sourceManifest.corpus_snapshot_id, snapshot.snapshot_id);
  assert.equal(queryDataset.corpus_snapshot_id, snapshot.snapshot_id);
  assert.equal(scenarioDataset.corpus_snapshot_id, snapshot.snapshot_id);
  assert.deepEqual(schemaCatalog.scope_dependent_review_targets, {
    "reviewer-decisions.jsonl": {
      query: { required: ["query_id"], forbidden: ["annotation_id"] },
      query_passage: { required: ["annotation_id"], forbidden: ["query_id"] }
    },
    "adjudications.jsonl": {
      query: { required: ["query_id"], forbidden: ["annotation_id"] },
      query_passage: { required: ["annotation_id"], forbidden: ["query_id"] },
      rule: "The target and scope are inferred from the exclusive target field and must match every referenced submitted decision."
    },
    "approvals.jsonl": {
      query: { required: ["query_id"], forbidden: ["annotation_id"] },
      query_passage: { required: ["annotation_id"], forbidden: ["query_id"] },
      rule: "The target and scope must match every referenced submitted decision and any adjudication."
    }
  });
  assert.deepEqual(schemaCatalog.allowed_values.review_workflow, ["formal_independent", "provisional_single_reviewer"]);
  assert(schemaCatalog.record_contracts["corpus-relevance/reviewer-decisions.jsonl"].includes("review_workflow"));
  assert(!schemaCatalog.record_contracts["corpus-relevance/reviewer-decisions.jsonl"].includes("annotation_id"));
  assert(!schemaCatalog.record_contracts["corpus-relevance/adjudications.jsonl"].includes("annotation_id"));
  assert(!schemaCatalog.record_contracts["corpus-relevance/approvals.jsonl"].includes("annotation_id"));
  assert.equal(sourceManifest.documents.length, 5);
  assert.equal(chunks.length, 5);
  assert.equal(queryDataset.queries.length, 38);
  assert.equal(queryDataset.queries.filter((q) => q.text_version === "original").length, 24);
  assert.equal(queryDataset.queries.filter((q) => q.text_version === "paraphrase").length, 12);
  assert.equal(queryDataset.queries.filter((q) => q.text_version === "corrected_candidate").length, 2);
  assert.equal(scenarioDataset.scenarios.length, 11);
  assert.equal(candidates.length, 190);

  unique(sourceManifest.documents, "document_id", "document IDs");
  unique(chunks, "chunk_id", "local chunk IDs");
  unique(queryDataset.queries, "query_id", "query IDs");
  unique(scenarioDataset.scenarios, "scenario_id", "scenario IDs");
  unique(candidates, "annotation_id", "annotation candidate IDs");
  unique(candidates.map((candidate) => ({ id: `${candidate.query_id}|${candidate.chunk_id}` })), "id", "query/chunk pairs");

  const expectedOriginalIds = Array.from({ length: 24 }, (_, i) => `Q${String(i + 1).padStart(2, "0")}`);
  const expectedParaphraseIds = Array.from({ length: 12 }, (_, i) => `P${String(i + 1).padStart(2, "0")}`);
  assert.deepEqual(queryDataset.queries.filter((q) => q.text_version === "original").map((q) => q.query_id).sort(), expectedOriginalIds);
  assert.deepEqual(queryDataset.queries.filter((q) => q.text_version === "paraphrase").map((q) => q.query_id).sort(), expectedParaphraseIds);
  assert.deepEqual(queryDataset.queries.filter((q) => q.text_version === "corrected_candidate").map((q) => q.query_id).sort(), ["P03-C1", "P12-C1"]);
  const acceptedText = {
    Q01: "What kind of world does Elden Ring offer players?",
    Q02: "Who is the Tarnished, and what is their overall goal?",
    Q03: "What happened to the Elden Ring, Marika’s children, and the Great Runes?",
    Q04: "How is Elden Ring’s story communicated to players?",
    Q05: "Which Elden Ring actions use stamina, and why does it matter?",
    Q06: "What can Ashes of War change about a weapon?",
    Q07: "How do sorceries and incantations differ in the local notes?",
    Q08: "Where can Spirit Ashes be summoned, according to the notes?",
    Q09: "What general behavior of Elden Ring bosses is described, and what playstyle response is mentioned?",
    Q10: "What choices does the Dark Souls overview describe near the end of the game?",
    Q11: "How does Dark Souls’ world layout reward exploration?",
    Q12: "What happens when a player dies in Dark Souls, according to the overview?",
    Q13: "How does equipment load affect Dark Souls rolls?",
    Q14: "What trade-off does Dark Souls combat create between attacking and defending?",
    Q15: "What does the Dark Souls combat document say players need to learn to beat bosses reliably?",
    Q16: "How do Elden Ring and Dark Souls differ in world structure and combat pace?",
    Q17: "Give me a step-by-step guide to defeating Malenia.",
    Q18: "What are the steps and choices in Ranni’s quest and ending?",
    Q19: "Where can I find a particular Elden Ring weapon, and what are its stats for a current build?",
    Q20: "What does Shadow of the Erdtree add, and how do its bosses work?",
    Q21: "How do Skyrim faction questlines affect the ending?",
    Q22: "How do I defeat a Tears of the Kingdom boss, and where is its required gear?",
    Q23: "Compare Elden Ring and Baldur’s Gate 3 character builds and quest choices.",
    Q24: "What is the best build?",
    P01: "Why can I explore the Lands Between without following a fixed route?",
    P02: "What is the Tarnished supposed to accomplish after being called back?",
    P03: "Why did Marika’s children end up holding different Great Runes?",
    P04: "Where does Elden Ring place clues that help players piece together its story?",
    P05: "Why do I need to manage a resource while attacking, blocking, and dodging in Elden Ring?",
    P06: "Can I alter a weapon’s elemental damage and special move in Elden Ring?",
    P07: "Which magic school uses Intelligence, which uses Faith, and what catalyst is needed?",
    P08: "Are Spirit Ash allies available in every area?",
    P09: "How do Lordran’s areas connect back to earlier routes and checkpoints?",
    P10: "Why can carrying more weight change how quickly or far I roll in Dark Souls?",
    P11: "What should I learn about a Dark Souls boss before I can beat it consistently?",
    P12: "How does Elden Ring’s open exploration compare with Dark Souls’ connected map?",
    "P03-C1": "How were Great Runes held by Marika’s children after the Shattering?",
    "P12-C1": "How do the games differ in world layout and combat pace?"
  };
  for (const query of queryDataset.queries) {
    assert.equal(query.query_text, acceptedText[query.query_id], `Accepted wording changed for ${query.query_id}`);
  }
  const expectedSplitByGroup = new Map([
    ["Q01", "development"],
    ["Q02", "development"],
    ["Q03", "development"],
    ["Q04", "held_out"],
    ["Q05", "development"],
    ["Q06", "development"],
    ["Q07", "held_out"],
    ["Q08", "development"],
    ["Q09", "development"],
    ["Q10", "development"],
    ["Q11", "held_out"],
    ["Q12", "development"],
    ["Q13", "development"],
    ["Q14", "development"],
    ["Q15", "held_out"],
    ["Q16", "development"],
    ["Q17", "held_out"],
    ["Q18", "development"],
    ["Q19", "held_out"],
    ["Q20", "held_out"],
    ["Q21", "development"],
    ["Q22", "held_out"],
    ["Q23", "held_out"],
    ["Q24", "development"]
  ]);
  const splitByGroup = new Map();
  for (const query of queryDataset.queries) {
    const expectedSplit = expectedSplitByGroup.get(query.query_group_id);
    assert(expectedSplit, `Unexpected query group ${query.query_group_id}`);
    if (!splitByGroup.has(query.query_group_id)) splitByGroup.set(query.query_group_id, query.split);
    assert.equal(query.split, splitByGroup.get(query.query_group_id), "All variants in a query group must share one split");
    assert.equal(query.split, expectedSplit, `Incorrect approved split for ${query.query_id}`);
  }
  assert.equal(splitByGroup.size, expectedSplitByGroup.size);
  assert.equal(queryDataset.queries.filter((query) => query.split === "development").length, 25);
  assert.equal(queryDataset.queries.filter((query) => query.split === "held_out").length, 13);

  const queryById = new Map(queryDataset.queries.map((q) => [q.query_id, q]));
  for (const query of queryDataset.queries) {
    assert(["answerable", "partially_answerable", "not_answerable", "ambiguous"].includes(query.seed_expectation.query_answerability));
    if (query.text_version === "original") {
      assert.equal(query.parent_query_id, null);
      assert.equal(query.query_group_id, query.query_id);
    } else {
      const parent = queryById.get(query.parent_query_id);
      assert(parent && parent.text_version === "original", `${query.query_id} must reference an original query`);
      assert.equal(query.query_group_id, parent.query_group_id, `${query.query_id} must share its parent's group`);
    }
    assert.deepEqual(queryDataset.parent_relationships, Object.fromEntries(
      queryDataset.queries.filter((query) => query.parent_query_id !== null)
        .map((query) => [query.query_id, query.parent_query_id])
    ));
    assert.equal(query.seed_expectation.status, "unreviewed_expectation");
  }
  assert.equal(queryById.get("Q19").seed_expectation.query_answerability, "ambiguous");
  assert.equal(queryById.get("Q19").query_text, "Where can I find a particular Elden Ring weapon, and what are its stats for a current build?");
  assert.equal(queryById.get("P03").query_text, "Why did Marika’s children end up holding different Great Runes?");
  assert.equal(queryById.get("P03-C1").query_text, "How were Great Runes held by Marika’s children after the Shattering?");
  assert.equal(queryById.get("P12").query_text, "How does Elden Ring’s open exploration compare with Dark Souls’ connected map?");
  assert.equal(queryById.get("P12-C1").query_text, "How do the games differ in world layout and combat pace?");

  const docById = new Map(sourceManifest.documents.map((doc) => [doc.document_id, doc]));
  const chunkById = new Map(chunks.map((chunk) => [chunk.chunk_id, chunk]));
  const expectedPairs = new Set();
  for (const query of queryDataset.queries) {
    for (const chunk of chunks) expectedPairs.add(`${query.query_id}|${chunk.chunk_id}`);
  }
  for (const candidate of candidates) {
    const query = queryById.get(candidate.query_id);
    const doc = docById.get(candidate.document_id);
    const chunk = chunkById.get(candidate.chunk_id);
    assert(query && doc && chunk, `Candidate ${candidate.annotation_id} has an invalid reference`);
    assert.equal(candidate.query_group_id, query.query_group_id);
    assert.equal(candidate.corpus_snapshot_id, snapshot.snapshot_id);
    assert.deepEqual(candidate.expected_game, query.expected_game);
    assert.equal(candidate.actual_passage_game, chunk.game_slug === "elden-ring" ? "Elden Ring" : "Dark Souls");
    assert.equal(doc.document_id, chunk.document_id);
    assert.equal(candidate.split, query.split);
    assert.equal(candidate.human_approval_status, "not_approved");
    assert.equal(candidate.seed_expectation.game_match.status, "unreviewed_expectation");
    const relevance = candidate.seed_expectation.passage_relevance;
    assert(["unassigned", "unreviewed_expectation"].includes(relevance.status));
    if (relevance.status === "unreviewed_expectation") {
      assert(["Relevant", "Partially relevant", "Irrelevant", "Unknown / insufficient evidence"].includes(relevance.value));
      assert(relevance.explanation);
    } else {
      assert.equal(relevance.value, null);
    }
    assert(expectedPairs.delete(`${candidate.query_id}|${candidate.chunk_id}`), "Duplicate or unexpected query/chunk pair");
  }
  assert.equal(expectedPairs.size, 0, "Every query version must be paired with every chunk");
  assert.equal(candidates.filter((candidate) => candidate.split === "development").length, 125);
  assert.equal(candidates.filter((candidate) => candidate.split === "held_out").length, 65);

  for (const doc of sourceManifest.documents) {
    const sourcePath = path.join(backend, doc.source_path);
    const raw = fs.readFileSync(sourcePath);
    const rawText = raw.toString("utf8");
    const normalized = normalizeText(raw.toString("utf8"));
    const pieces = chunkText(normalized);
    const expectedId = `${path.basename(path.dirname(doc.source_path))}-${path.basename(doc.source_path, path.extname(doc.source_path))}`;
    const heading = rawText.match(/^\s*#\s+(.+)$/m);
    assert.equal(doc.document_id, expectedId);
    assert.equal(doc.game_slug, path.basename(path.dirname(doc.source_path)));
    assert.equal(doc.category, path.basename(doc.source_path, path.extname(doc.source_path)));
    assert.equal(doc.extracted_title, heading ? heading[1].trim() : doc.category);
    assert.equal(raw.length, doc.source_file_size_bytes, `Source size mismatch: ${doc.document_id}`);
    assert.equal(sha256(raw), doc.source_file_sha256, `Source hash mismatch: ${doc.document_id}`);
    assert.equal(sha256(Buffer.from(normalized, "utf8")), doc.normalized_document_sha256, `Normalized hash mismatch: ${doc.document_id}`);
    assert.equal(wordCount(normalized), doc.normalized_document_word_count);
    assert.equal(pieces.length, doc.chunk_count);
    assert.deepEqual(doc.expected_chunk_ids, pieces.map((_, index) => `${doc.document_id}-chunk-${index}`));
    for (let index = 0; index < pieces.length; index += 1) {
      const chunk = chunkById.get(doc.expected_chunk_ids[index]);
      assert(chunk, `Missing chunk ${doc.expected_chunk_ids[index]}`);
      assert.equal(chunk.text, pieces[index], `Chunk text mismatch: ${chunk.chunk_id}`);
      assert.equal(chunk.chunk_index, index);
      assert.equal(chunk.chunk_count, pieces.length);
      assert.equal(chunk.whitespace_token_count, wordCount(pieces[index]));
      assert.equal(sha256(Buffer.from(pieces[index], "utf8")), chunk.chunk_sha256);
      assert.equal(chunk.qdrant_point_id, null);
    }
  }
  const fingerprintMaterial = sourceManifest.documents.map((doc) =>
    [doc.document_id, doc.source_file_sha256, doc.normalized_document_sha256, ...doc.expected_chunk_ids].join("|")
  ).join("\n");
  assert.equal(sha256(fingerprintMaterial), snapshot.manifest_fingerprint);
  assert.equal(snapshot.snapshot_id, `uga-local-knowledge-${snapshot.manifest_fingerprint.slice(0, 16).toLowerCase()}`);

  const scenarioById = new Map(scenarioDataset.scenarios.map((scenario) => [scenario.scenario_id, scenario]));
  const expectedScenarioParents = {
    HN01: "Q05",
    HN02: "Q13",
    HN03: "Q10",
    HN04: "Q08",
    HN05: "Q11",
    MX01: "Q06",
    MX02: "Q09",
    MX03: "Q17",
    MX04: "Q23",
    MX05: "Q21",
    MX06: "Q24"
  };
  for (const id of Object.keys(expectedScenarioParents)) {
    assert(scenarioById.has(id), `Missing scenario ${id}`);
    const scenario = scenarioById.get(id);
    assert.equal(scenario.parent_query_id, expectedScenarioParents[id], `Scenario ${id} has an unexpected parent query`);
    assert(queryById.has(scenario.parent_query_id), `Scenario ${id} references an unknown query`);
    assert.equal(scenario.query_group_id, queryById.get(scenario.parent_query_id).query_group_id);
    assert.equal(scenario.status, "unreviewed_expectation");
    for (const candidate of scenario.expected_document_chunk_candidates) {
      assert(docById.has(candidate.document_id) && chunkById.has(candidate.chunk_id), `Scenario ${id} has an invalid chunk reference`);
      assert.equal(chunkById.get(candidate.chunk_id).document_id, candidate.document_id);
      assert.equal(candidate.expected_seed_labels.status, "unreviewed_expectation");
      assert(["Relevant", "Partially relevant", "Irrelevant", "Unknown / insufficient evidence"].includes(candidate.expected_seed_labels.passage_relevance));
      assert(["match", "mismatch", "not_applicable", "unknown"].includes(candidate.expected_seed_labels.game_match));
      assert(["sufficient", "partial", "insufficient", "not_assessed"].includes(candidate.expected_seed_labels.evidence_sufficiency));
    }
  }
  const hn02 = scenarioById.get("HN02");
  assert.equal(hn02.expected_document_chunk_candidates.find((c) => c.document_id === "elden-ring-combat").expected_seed_labels.passage_relevance, "Irrelevant");
  assert.equal(hn02.expected_document_chunk_candidates.find((c) => c.document_id === "dark-souls-combat").expected_seed_labels.passage_relevance, "Relevant");
  assert.equal(candidates.find((candidate) => candidate.query_id === "Q13" && candidate.document_id === "elden-ring-combat").seed_expectation.passage_relevance.value, "Irrelevant");
  for (const queryId of ["Q16", "P12-C1"]) {
    const relevant = candidates.filter((candidate) => candidate.query_id === queryId && candidate.seed_expectation.passage_relevance.value === "Relevant");
    assert.equal(relevant.length, 4);
    assert(relevant.every((candidate) => candidate.seed_expectation.evidence_sufficiency.value === "partial"));
  }
  for (const docId of ["elden-ring-combat", "dark-souls-combat", "elden-ring-lore"]) {
    const candidate = candidates.find((record) => record.query_id === "P12" && record.document_id === docId);
    assert.equal(candidate.seed_expectation.passage_relevance.value, "Irrelevant");
  }

  validateReviewWorkflow(decisions, disputes, adjudications, approvals, candidates, queryById, docById);
  const approvedCandidateIds = new Set(approvals
    .filter((record) => record.approval_status === "approved" && typeof record.annotation_id === "string")
    .map((record) => record.annotation_id));
  for (const candidate of candidates) {
    assert.equal(candidate.human_approval_status, approvedCandidateIds.has(candidate.annotation_id) ? "approved" : "not_approved");
  }
  const runById = new Map(retrievalRuns.map((run) => [run.retrieval_run_id, run]));
  unique(retrievalRuns, "retrieval_run_id", "retrieval run IDs");
  unique(outcomes, "query_outcome_id", "query outcome IDs");
  unique(results, "retrieval_result_id", "retrieval result IDs");
  unique(outcomes.map((outcome) => ({ id: `${outcome.retrieval_run_id}|${outcome.query_id}` })), "id", "run/query outcome pairs");
  for (const run of retrievalRuns) {
    assert(run.corpus_snapshot_id === snapshot.snapshot_id);
    assert(run.started_at && run.retrieval_configuration);
  }
  for (const outcome of outcomes) {
    assert(runById.has(outcome.retrieval_run_id), `Outcome references unknown run ${outcome.retrieval_run_id}`);
    assert(queryById.has(outcome.query_id), `Outcome references unknown query ${outcome.query_id}`);
    assert.equal(outcome.corpus_snapshot_id, snapshot.snapshot_id);
    assert(["success_with_results", "success_no_results", "failure"].includes(outcome.outcome));
    const matches = results.filter((result) => result.retrieval_run_id === outcome.retrieval_run_id && result.query_id === outcome.query_id);
    if (outcome.outcome === "success_with_results") assert(matches.length > 0 && outcome.result_count === matches.length && outcome.failure === null);
    if (outcome.outcome === "success_no_results") assert(matches.length === 0 && outcome.result_count === 0 && outcome.failure === null);
    if (outcome.outcome === "failure") assert(matches.length === 0 && outcome.failure && outcome.result_count === null);
  }
  unique(results.map((result) => ({ id: `${result.retrieval_run_id}|${result.query_id}|rank:${result.rank}` })), "id", "run/query result ranks");
  unique(results.map((result) => ({ id: `${result.retrieval_run_id}|${result.query_id}|${result.chunk_id}` })), "id", "run/query returned chunks");
  for (const result of results) {
    assert(runById.has(result.retrieval_run_id));
    assert(queryById.has(result.query_id) && chunkById.has(result.chunk_id));
    assert.equal(chunkById.get(result.chunk_id).document_id, result.document_id);
    assert(Number.isInteger(result.rank) && result.rank > 0);
    assert(Number.isFinite(result.raw_score));
    assert(outcomes.some((outcome) => outcome.retrieval_run_id === result.retrieval_run_id && outcome.query_id === result.query_id && outcome.outcome === "success_with_results"));
    if (result.approved_annotation_id !== null) {
      assert(candidates.some((candidate) => candidate.annotation_id === result.approved_annotation_id && candidate.query_id === result.query_id && candidate.chunk_id === result.chunk_id));
      assert(approvedCandidateIds.has(result.approved_annotation_id));
    }
  }

  console.log(JSON.stringify({
    status: "PASS",
    corpus_snapshot_id: snapshot.snapshot_id,
    source_documents: sourceManifest.documents.length,
    chunks: chunks.length,
    originals: 24,
    paraphrases: 12,
    corrected_candidates: 2,
    queries_total: queryDataset.queries.length,
    query_groups: splitByGroup.size,
    development_query_groups: [...splitByGroup.values()].filter((split) => split === "development").length,
    held_out_query_groups: [...splitByGroup.values()].filter((split) => split === "held_out").length,
    development_query_versions: queryDataset.queries.filter((query) => query.split === "development").length,
    held_out_query_versions: queryDataset.queries.filter((query) => query.split === "held_out").length,
    scenarios: scenarioDataset.scenarios.length,
    annotation_candidates: candidates.length,
    development_annotation_candidates: candidates.filter((candidate) => candidate.split === "development").length,
    held_out_annotation_candidates: candidates.filter((candidate) => candidate.split === "held_out").length,
    reviewer_decisions: decisions.length,
    query_scope_decisions: decisions.filter((decision) => decision.decision_scope === "query").length,
    query_passage_decisions: decisions.filter((decision) => decision.decision_scope === "query_passage").length,
    metadata_disputes: disputes.length,
    adjudications: adjudications.length,
    query_adjudications: adjudications.filter((record) => typeof record.query_id === "string").length,
    query_passage_adjudications: adjudications.filter((record) => typeof record.annotation_id === "string").length,
    approvals: approvals.length,
    query_approvals: approvals.filter((record) => typeof record.query_id === "string").length,
    query_passage_approvals: approvals.filter((record) => typeof record.annotation_id === "string").length,
    retrieval_runs: retrievalRuns.length,
    query_outcomes: outcomes.length,
    retrieval_results: results.length
  }, null, 2));
}

validate();
