import { SCHEMA_VERSION } from "@dialectic/shared";

export { SCHEMA_VERSION };

/** DDL for a game / template database (spec section 6). `position` columns preserve template array order. */
export const DDL = `
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE propositions (
  id TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  position INTEGER NOT NULL
) STRICT;

CREATE TABLE characters (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  persona TEXT NOT NULL,
  is_player INTEGER NOT NULL CHECK (is_player IN (0, 1)),
  opening_line TEXT,
  weight_asserted INTEGER NOT NULL,
  weight_demonstrated INTEGER NOT NULL,
  position INTEGER NOT NULL
) STRICT;

CREATE TABLE facts (
  proposition_id TEXT PRIMARY KEY REFERENCES propositions(id),
  value INTEGER NOT NULL CHECK (value IN (0, 1)),
  source TEXT NOT NULL
) STRICT;

CREATE TABLE visibility (
  character_id TEXT NOT NULL REFERENCES characters(id),
  proposition_id TEXT NOT NULL REFERENCES propositions(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (character_id, proposition_id)
) STRICT;

CREATE TABLE beliefs (
  character_id TEXT NOT NULL REFERENCES characters(id),
  proposition_id TEXT NOT NULL REFERENCES propositions(id),
  score INTEGER NOT NULL CHECK (score BETWEEN -100 AND 100),
  PRIMARY KEY (character_id, proposition_id)
) STRICT;

CREATE TABLE belief_rules (
  id INTEGER PRIMARY KEY,
  character_id TEXT NOT NULL REFERENCES characters(id),
  proposition_id TEXT NOT NULL REFERENCES propositions(id),
  kind TEXT NOT NULL,
  speaker_id TEXT REFERENCES characters(id),
  delta INTEGER NOT NULL
) STRICT;

CREATE TABLE fact_rules (
  id TEXT PRIMARY KEY,
  priority INTEGER NOT NULL,
  when_json TEXT NOT NULL,
  set_proposition_id TEXT NOT NULL REFERENCES propositions(id),
  set_value INTEGER NOT NULL CHECK (set_value IN (0, 1)),
  position INTEGER NOT NULL
) STRICT;

CREATE TABLE objectives (
  id TEXT PRIMARY KEY,
  outcome TEXT NOT NULL CHECK (outcome IN ('win', 'lose')),
  priority INTEGER NOT NULL,
  description TEXT NOT NULL,
  when_json TEXT NOT NULL,
  position INTEGER NOT NULL
) STRICT;

CREATE TABLE dialogues (
  id INTEGER PRIMARY KEY,
  character_id TEXT NOT NULL REFERENCES characters(id),
  status TEXT NOT NULL CHECK (status IN ('open', 'resolving', 'resolved')),
  end_reason TEXT CHECK (end_reason IN ('player', 'character', 'turn_cap')),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  last_error TEXT,
  resolved_game_status TEXT,
  resolved_outcome_objective_id TEXT
) STRICT;

CREATE TABLE turns (
  id INTEGER PRIMARY KEY,
  dialogue_id INTEGER NOT NULL REFERENCES dialogues(id),
  seq INTEGER NOT NULL,
  speaker_id TEXT NOT NULL REFERENCES characters(id),
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (dialogue_id, seq)
) STRICT;

CREATE TABLE evidence (
  dialogue_id INTEGER NOT NULL REFERENCES dialogues(id),
  seq INTEGER NOT NULL,
  proposition_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  speaker_id TEXT NOT NULL,
  disposition TEXT NOT NULL CHECK (disposition IN ('applied', 'rejected_by_fact', 'invalid', 'duplicate', 'self')),
  PRIMARY KEY (dialogue_id, seq)
) STRICT;

CREATE TABLE belief_changes (
  id INTEGER PRIMARY KEY,
  dialogue_id INTEGER NOT NULL REFERENCES dialogues(id),
  character_id TEXT NOT NULL,
  proposition_id TEXT NOT NULL,
  before INTEGER NOT NULL,
  after INTEGER NOT NULL
) STRICT;

CREATE TABLE fact_changes (
  id INTEGER PRIMARY KEY,
  dialogue_id INTEGER NOT NULL REFERENCES dialogues(id),
  proposition_id TEXT NOT NULL,
  before INTEGER CHECK (before IN (0, 1)),
  after INTEGER NOT NULL CHECK (after IN (0, 1)),
  rule_id TEXT NOT NULL
) STRICT;

CREATE TABLE llm_calls (
  id INTEGER PRIMARY KEY,
  dialogue_id INTEGER REFERENCES dialogues(id),
  kind TEXT NOT NULL CHECK (kind IN ('turn', 'tag')),
  model TEXT NOT NULL,
  ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
  error TEXT,
  cost_usd REAL,
  duration_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX idx_turns_dialogue ON turns(dialogue_id, seq);
CREATE INDEX idx_belief_changes_dialogue ON belief_changes(dialogue_id);
CREATE INDEX idx_fact_changes_dialogue ON fact_changes(dialogue_id);
CREATE INDEX idx_llm_calls_dialogue ON llm_calls(dialogue_id);
`;
