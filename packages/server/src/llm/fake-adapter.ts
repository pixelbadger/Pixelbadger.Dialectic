import {
  type CharacterReply,
  type CharacterTurnContext,
  type EvidenceKind,
  type EvidenceTag,
  type LlmAdapter,
  type LlmCallMeta,
  LlmError,
  type TagContext,
} from "@dialectic/shared";

const TAG_RE =
  /#tag\((asserted_true|asserted_false|demonstrated_true|demonstrated_false),([a-z][a-z0-9_]*)\)/g;

function fakeMeta(kind: "turn" | "tag", ok: boolean, error: string | null): LlmCallMeta {
  return { kind, model: "fake", ok, error, costUsd: 0, durationMs: 0 };
}

/** Deterministic adapter for tests and E2E. Stateful only for fail-once markers. */
export class FakeAdapter implements LlmAdapter {
  private failedTurns = new Set<string>();
  private failedTags = new Set<string>();

  async characterTurn(
    ctx: CharacterTurnContext,
  ): Promise<{ reply: CharacterReply; meta: LlmCallMeta }> {
    const last = ctx.transcript[ctx.transcript.length - 1];
    if (!last)
      throw new LlmError("fake failure: empty transcript", fakeMeta("turn", false, "fake failure"));
    if (last.text.includes("#fail-turn")) {
      const key = JSON.stringify([ctx.character.id, ctx.transcript.length, last.text]);
      if (!this.failedTurns.has(key)) {
        this.failedTurns.add(key);
        throw new LlmError("fake failure", fakeMeta("turn", false, "fake failure"));
      }
    }
    return {
      reply: {
        line: `${ctx.character.name} hears: ${last.text}`,
        endsDialogue: last.text.includes("#end"),
      },
      meta: fakeMeta("turn", true, null),
    };
  }

  async tagEvidence(ctx: TagContext): Promise<{ tags: EvidenceTag[]; meta: LlmCallMeta }> {
    const playerIds = new Set(ctx.characters.filter((c) => c.isPlayer).map((c) => c.id));
    const playerLines = ctx.transcript.filter((l) => playerIds.has(l.speakerId));
    if (playerLines.some((l) => l.text.includes("#fail-tag"))) {
      const key = JSON.stringify(ctx.transcript);
      if (!this.failedTags.has(key)) {
        this.failedTags.add(key);
        throw new LlmError("fake failure", fakeMeta("tag", false, "fake failure"));
      }
    }
    const tags: EvidenceTag[] = [];
    for (const line of playerLines) {
      for (const m of line.text.matchAll(TAG_RE)) {
        tags.push({
          propositionId: m[2] as string,
          kind: m[1] as EvidenceKind,
          speakerId: line.speakerId,
        });
      }
    }
    return { tags, meta: fakeMeta("tag", true, null) };
  }
}
