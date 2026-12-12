import type { PhotographWithPalette } from "@/lib/photographs/types";

export function PaletteIndicator({
  photograph,
}: {
  photograph: PhotographWithPalette;
}) {
  if (!photograph.palette.length) {
    return (
      <span className="flex items-center gap-2 text-xs">
        No extracted palette · Not available in colour matches
      </span>
    );
  }

  return (
    <ul aria-label="Extracted palette" className="flex flex-wrap gap-1">
      {photograph.palette.map((colour) => (
        <li
          className="size-5 border border-border"
          key={colour.rank}
          style={{ backgroundColor: colour.hex }}
          title={colour.hex}
        ><span className="sr-only">Colour {colour.rank}: {colour.hex}</span></li>
      ))}
    </ul>
  );
}
