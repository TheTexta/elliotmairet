export const cacheTags = {
  photographCatalogue: "photograph-catalogue",
  photographDetails: "photograph-details",
  palettes: "photograph-palettes",
} as const;

export const photographCacheTags = [
  cacheTags.photographCatalogue,
  cacheTags.photographDetails,
] as const;

export const paletteCacheTags = [
  cacheTags.palettes,
] as const;
