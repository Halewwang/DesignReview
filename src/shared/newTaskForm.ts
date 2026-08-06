export type FigmaReviewUrlError = "required" | "invalid";

export type FigmaReviewUrlValidation = {
  input: string;
  normalizedUrl: string;
  error: FigmaReviewUrlError | null;
};

export function validateFigmaReviewUrl(value: string): FigmaReviewUrlValidation {
  const input = value;
  const normalizedUrl = value.trim();
  if (!normalizedUrl) return { input, normalizedUrl: "", error: "required" };

  try {
    const url = new URL(normalizedUrl);
    const isFigmaHost = url.hostname === "figma.com" || url.hostname.endsWith(".figma.com");
    const hasFileKey = /^\/(?:design|file)\/[^/]+(?:\/|$)/.test(url.pathname);
    if (url.protocol !== "https:" || !isFigmaHost || !hasFileKey) {
      return { input, normalizedUrl: "", error: "invalid" };
    }
    return { input, normalizedUrl, error: null };
  } catch {
    return { input, normalizedUrl: "", error: "invalid" };
  }
}

export function clearUploadDraftState<T>() {
  return { images: [] as T[], uploadErrors: {} as Record<string, string> };
}
