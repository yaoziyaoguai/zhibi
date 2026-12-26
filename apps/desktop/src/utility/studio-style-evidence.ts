import type { BookChapterDocument, BookWorkspaceListing } from "@zhibi/book";
import { sentenceRanges } from "@zhibi/narrative";
import type { StudioTaskInput } from "../shared/studio-contract.js";

export function resolveEffectiveStyleId(
  listing: BookWorkspaceListing, task: StudioTaskInput, official: BookChapterDocument | null, previous: BookChapterDocument | null,
): string | undefined {
  const { styles } = listing;
  return task.scene?.styleId ?? official?.styleId ?? previous?.styleId ??
    (styles.healthy && styles.profiles.length === 1 ? styles.profiles[0]!.id : undefined);
}

export function buildStyleRhythmGuidance(examples: readonly string[]): string | undefined {
  if (examples.length < 2) return;
  const lengths = [];
  for (const text of examples) {
    for (const { fromU16, toU16 } of sentenceRanges(text)) {
      const length = Array.from(text.slice(fromU16, toU16).replace(/[\s\p{P}]/gu, "")).length;
      if (length) lengths.push(length);
    }
  }
  if (lengths.length < 2) return;
  lengths.sort((a, b) => a - b);
  const middle = Math.floor(lengths.length / 2);
  const median = lengths.length % 2 ? lengths[middle]! : Math.round((lengths[middle - 1]! + lengths[middle]!) / 2);
  return `参考节奏：样章中位句长约 ${median} 字，长短可随动作和停顿错落，允许高潮与静场自然变化。`;
}
