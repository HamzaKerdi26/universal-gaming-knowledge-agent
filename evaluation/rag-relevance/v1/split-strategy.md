# RAG evaluation split strategy

The split is assigned at the `query_group_id` level. Every original query, paraphrase, and corrected candidate in a group remains together.

## Approved assignments

- **Development (15 groups):** Q01, Q02, Q03, Q05, Q06, Q08, Q09, Q10, Q12, Q13, Q14, Q16, Q18, Q21, Q24.
- **Held out (9 groups):** Q04, Q07, Q11, Q15, Q17, Q19, Q20, Q22, Q23.

This corresponds to 25 development and 13 held-out query versions, and 125 development and 65 held-out query–passage candidates.

## Scope and use

Both splits use the same five corpus chunks from the frozen corpus snapshot. This evaluates query generalization over a fixed corpus; it does not evaluate generalization to unseen documents or games.

Use development data for exploratory calibration. Keep held-out data untouched until the relevance method and threshold are fixed; use it for the final evaluation only afterward. The small number of query groups and fixed, small corpus limit the strength and generalizability of conclusions.
