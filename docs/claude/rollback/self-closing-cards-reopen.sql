-- Self-closing cards: reopen ONLY what LeadFlow closed by itself (2026-12-29). Never needed for a normal rollback.
-- Run by the owner, and only after the code is rolled back (otherwise LeadFlow closes them again within a minute).
-- Nothing is deleted, and cards closed by a person or an AI teammate are not touched.

-- 1. Board cards
UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.boardCard.doneBy', NULL, '$.boardCard.doneAt', NULL, '$.boardCard.note', NULL,
    '$.boardCard.v', JSON_EXTRACT(metadata, '$.boardCard.v') + 1)
  WHERE channel = 'command' AND metadata LIKE '%Closed by LeadFlow: %' AND JSON_VALID(metadata)
    AND JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.boardCard.doneBy')) = 'LeadFlow';

-- 2. Launch27 change cards
UPDATE ops_chat_messages SET metadata = JSON_REMOVE(metadata, '$.resolution'), cardStatus = 'active'
  WHERE quickAction = 'launch27_change' AND cardStatus = 'resolved' AND JSON_VALID(metadata)
    AND JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.resolution.outcome')) = 'matched';

-- 3. "Our reply didn't send" tasks (their steps stay ticked)
UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.task.status', 'unclaimed', '$.task.owner', NULL, '$.task.claimedAt', NULL,
    '$.task.completedAt', NULL, '$.task.completedBy', NULL, '$.task.completionNote', NULL)
  WHERE quickAction = 'claude_customer_task' AND JSON_VALID(metadata)
    AND JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.task.completedBy.id')) = 'leadflow-ai'
    AND JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.task.completionNote')) LIKE 'Closed by LeadFlow: %';

-- 4. Missed calls
UPDATE missed_calls SET calledBack = 0, calledBackAt = NULL, calledBackByAgentName = NULL, notes = NULL
  WHERE calledBack = 1 AND calledBackByAgentName = 'LeadFlow' AND notes LIKE 'Closed by LeadFlow: %';

-- 5. Callbacks
UPDATE callback_tasks SET completed = 0, completedAt = NULL, completedByAgentName = NULL
  WHERE completed = 1 AND completedByAgentName LIKE 'LeadFlow: %';
