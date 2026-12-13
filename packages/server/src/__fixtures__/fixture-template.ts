import type { Template } from "@dialectic/shared";

/** A small template exercising every feature of the compiler, engine and DB. Not the Riddles template. */
export function fixtureTemplate(): Template {
  return {
    id: "fixture",
    title: "Fixture",
    description: "A fixture template",
    propositions: [
      { id: "door_is_open", description: "The door is open" },
      { id: "guard_is_asleep", description: "The guard is asleep" },
      { id: "player_has_key", description: "The player has the key" },
      { id: "player_is_honest", description: "The player is honest" },
      { id: "guard_lets_pass", description: "The guard lets the player pass" },
      { id: "guard_raises_alarm", description: "The guard raises the alarm" },
    ],
    characters: [
      { id: "hero", name: "Hero", persona: "The player.", isPlayer: true },
      {
        id: "guard",
        name: "Guard",
        persona: "A suspicious guard.",
        isPlayer: false,
        openingLine: "Halt! Who goes there?",
      },
      {
        id: "cook",
        name: "Cook",
        persona: "A chatty cook.",
        isPlayer: false,
        evidenceWeights: { asserted: 30, demonstrated: 60 },
      },
    ],
    facts: [
      { propositionId: "door_is_open", value: false },
      { propositionId: "player_has_key", value: true },
    ],
    visibility: [
      { characterId: "guard", propositionId: "door_is_open" },
      { characterId: "guard", propositionId: "guard_lets_pass" },
    ],
    initialBeliefs: [{ characterId: "guard", propositionId: "guard_is_asleep", score: -100 }],
    beliefRules: [
      { characterId: "guard", propositionId: "player_is_honest", kind: "asserted_true", delta: 60 },
      {
        characterId: "guard",
        propositionId: "player_is_honest",
        kind: "asserted_true",
        speakerId: "cook",
        delta: 10,
      },
    ],
    factRules: [
      {
        id: "pass_rule",
        priority: 10,
        when: [
          {
            type: "belief",
            characterId: "guard",
            propositionId: "player_is_honest",
            stance: "true",
          },
        ],
        set: { propositionId: "guard_lets_pass", value: true },
      },
      {
        id: "open_rule",
        priority: 20,
        when: [{ type: "fact", propositionId: "guard_lets_pass", value: true }],
        set: { propositionId: "door_is_open", value: true },
      },
      {
        id: "alarm_rule",
        priority: 5,
        when: [
          {
            type: "belief",
            characterId: "guard",
            propositionId: "player_is_honest",
            stance: "false",
          },
        ],
        set: { propositionId: "guard_raises_alarm", value: true },
      },
    ],
    objectives: [
      {
        id: "lose_alarm",
        outcome: "lose",
        priority: 1,
        description: "The alarm is raised",
        when: [{ type: "fact", propositionId: "guard_raises_alarm", value: true }],
      },
      {
        id: "win_door",
        outcome: "win",
        priority: 2,
        description: "The door is open",
        when: [{ type: "fact", propositionId: "door_is_open", value: true }],
      },
    ],
  };
}
