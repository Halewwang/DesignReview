export function clearUploadDraftState<T>() {
  return { images: [] as T[], uploadErrors: {} as Record<string, string> };
}
