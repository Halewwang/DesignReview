export type ImageFileLike = {
  name?: string;
  type: string;
  size: number;
};

export type ImageValidationOptions = {
  currentCount?: number;
  maxCount: number;
  messages?: Partial<Record<"tooMany" | "unsupported" | "tooLarge", string>>;
};

const supportedImageTypes = ["image/png", "image/jpeg", "image/webp"];
const maxImageBytes = 20 * 1024 * 1024;
export const DEFAULT_UPLOAD_DATA_URL_CHARACTER_BUDGET = 3_600_000;

type UploadDraft = {
  fileName: string;
  mimeType: string;
  dataUrl: string;
  size: number;
};

export type UploadRequestKeyCache = { signature: string; key: string };

type OptimizedImage = { dataUrl: string; mimeType: string };

type PrepareUploadOptions = {
  maxDataUrlCharacters?: number;
  optimize?: (dataUrl: string, maxCharacters: number) => Promise<OptimizedImage>;
  messages?: {
    optimizedStillTooLarge?: (fileName: string) => string;
    optimizationFailed?: string;
    readFailed?: string;
    unsupportedBrowser?: string;
    invalidLimit?: string;
  };
};

export function validateImageFiles<T extends ImageFileLike>(files: T[], options: ImageValidationOptions): T[] {
  const currentCount = options.currentCount ?? 0;
  if (currentCount + files.length > options.maxCount) {
    throw new Error(options.messages?.tooMany ?? `单个项目最多上传 ${options.maxCount} 张图片`);
  }

  return files.map((file) => {
    if (!supportedImageTypes.includes(file.type)) {
      throw new Error(options.messages?.unsupported ?? "仅支持 PNG、JPG、WebP 图片");
    }
    if (file.size > maxImageBytes) {
      throw new Error(options.messages?.tooLarge ?? "单张图片不能超过 20MB");
    }
    return file;
  });
}

export function partitionImageFiles<T extends ImageFileLike>(files: T[], options: ImageValidationOptions) {
  const accepted: T[] = [];
  const rejected: Array<{ file: T; reason: string }> = [];
  const currentCount = options.currentCount ?? 0;

  for (const file of files) {
    try {
      validateImageFiles([file], { ...options, currentCount: currentCount + accepted.length });
      accepted.push(file);
    } catch (error) {
      rejected.push({ file, reason: error instanceof Error ? error.message : "图片校验失败" });
    }
  }

  return { accepted, rejected };
}

export async function prepareUploadImageDrafts<T extends UploadDraft>(drafts: T[], options: PrepareUploadOptions = {}): Promise<T[]> {
  if (drafts.length === 0) return [];
  const totalBudget = positiveBudget(options.maxDataUrlCharacters ?? DEFAULT_UPLOAD_DATA_URL_CHARACTER_BUDGET, options.messages?.invalidLimit);
  if (drafts.reduce((total, draft) => total + draft.dataUrl.length, 0) <= totalBudget) return drafts;
  const imageBudgets = distributeUploadBudget(drafts.map((draft) => draft.dataUrl.length), totalBudget);
  const optimize = options.optimize ?? ((dataUrl, maxCharacters) => optimizeImageDataUrl(dataUrl, maxCharacters, options.messages));

  const prepared: T[] = [];
  for (const [index, draft] of drafts.entries()) {
    const imageBudget = imageBudgets[index];
    if (draft.dataUrl.length <= imageBudget) {
      prepared.push(draft);
      continue;
    }
    const optimized = await optimize(draft.dataUrl, imageBudget);
    if (!supportedImageTypes.includes(optimized.mimeType) || optimized.dataUrl.length > imageBudget) {
      throw new Error(options.messages?.optimizedStillTooLarge?.(draft.fileName) ?? `${draft.fileName}: 图片优化后仍超过在线提交限制，请拆分为多个任务`);
    }
    prepared.push({
      ...draft,
      fileName: replaceImageExtension(draft.fileName, optimized.mimeType),
      mimeType: optimized.mimeType,
      dataUrl: optimized.dataUrl,
      size: estimateDataUrlBytes(optimized.dataUrl)
    });
    await yieldToBrowser();
  }
  return prepared;
}

function distributeUploadBudget(lengths: number[], totalBudget: number) {
  const budgets = Array<number>(lengths.length).fill(0);
  const pending = lengths.map((length, index) => ({ length, index })).sort((left, right) => left.length - right.length);
  let remainingBudget = totalBudget;
  while (pending.length > 0) {
    const fairShare = Math.floor(remainingBudget / pending.length);
    const next = pending[0];
    if (next.length <= fairShare) {
      budgets[next.index] = next.length;
      remainingBudget -= next.length;
      pending.shift();
      continue;
    }
    for (const item of pending) budgets[item.index] = fairShare;
    break;
  }
  return budgets;
}

export function uploadRequestErrorMessage(status: number, serverMessage: unknown, fallback: string, payloadTooLargeMessage?: string) {
  if (status === 413 && payloadTooLargeMessage) return payloadTooLargeMessage;
  if (typeof serverMessage === "string" && serverMessage.trim()) return serverMessage;
  return fallback;
}

export function uploadRequestSignature(context: Record<string, unknown>, drafts: UploadDraft[]) {
  let hash = 2_166_136_261;
  const update = (value: string) => {
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 16_777_619);
    }
  };
  update(JSON.stringify(context));
  for (const draft of drafts) {
    update(draft.fileName);
    update(draft.mimeType);
    update(String(draft.size));
    update(draft.dataUrl);
  }
  return `${drafts.length}-${hash >>> 0}`;
}

export function uploadRequestKey(cache: UploadRequestKeyCache | undefined, signature: string): UploadRequestKeyCache {
  if (cache?.signature === signature) return cache;
  const random = globalThis.crypto?.randomUUID?.().replaceAll("-", "")
    ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  return { signature, key: `upload_${random}` };
}

async function optimizeImageDataUrl(dataUrl: string, maxCharacters: number, messages: PrepareUploadOptions["messages"]): Promise<OptimizedImage> {
  const image = await loadDataUrlImage(dataUrl, messages?.readFailed);
  const originalWidth = image.naturalWidth || image.width;
  const originalHeight = image.naturalHeight || image.height;
  if (!originalWidth || !originalHeight) throw new Error(messages?.readFailed ?? "图片读取失败");
  const maxInitialScale = Math.min(1, 8192 / Math.max(originalWidth, originalHeight), Math.sqrt(20_000_000 / (originalWidth * originalHeight)));
  let scale = maxInitialScale;
  let smallest: OptimizedImage | undefined;

  for (let pass = 0; pass < 8; pass += 1) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(originalWidth * scale));
    canvas.height = Math.max(1, Math.round(originalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error(messages?.unsupportedBrowser ?? "当前浏览器无法处理上传图片");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    for (const quality of [0.88, 0.78, 0.68, 0.58, 0.48, 0.38]) {
      const encoded = canvas.toDataURL("image/webp", quality);
      const mimeType = dataUrlMimeType(encoded);
      const candidate = { dataUrl: encoded, mimeType };
      if (!smallest || candidate.dataUrl.length < smallest.dataUrl.length) smallest = candidate;
      if (supportedImageTypes.includes(mimeType) && candidate.dataUrl.length <= maxCharacters) return candidate;
    }

    const ratio = Math.sqrt(maxCharacters / Math.max(1, smallest?.dataUrl.length ?? maxCharacters));
    scale *= Math.min(0.82, Math.max(0.55, ratio * 0.92));
  }

  if (smallest && supportedImageTypes.includes(smallest.mimeType) && smallest.dataUrl.length <= maxCharacters) return smallest;
  throw new Error(messages?.optimizationFailed ?? "图片优化后仍超过在线提交限制，请拆分为多个任务");
}

function loadDataUrlImage(dataUrl: string, readFailedMessage?: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(readFailedMessage ?? "图片读取失败"));
    image.src = dataUrl;
  });
}

function dataUrlMimeType(dataUrl: string) {
  return /^data:(image\/(?:png|jpeg|webp));base64,/i.exec(dataUrl)?.[1]?.toLowerCase() ?? "";
}

function replaceImageExtension(fileName: string, mimeType: string) {
  const extension = mimeType === "image/jpeg" ? ".jpg" : mimeType === "image/png" ? ".png" : ".webp";
  const base = fileName.replace(/\.(?:png|jpe?g|webp)$/i, "");
  return `${base || "图片"}${extension}`;
}

function estimateDataUrlBytes(dataUrl: string) {
  const payload = dataUrl.slice(dataUrl.indexOf(",") + 1);
  return Math.max(0, Math.floor(payload.length * 3 / 4) - (payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0));
}

function positiveBudget(value: number, invalidLimitMessage?: string) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(invalidLimitMessage ?? "图片上传限制配置不合法");
  return value;
}

function yieldToBrowser() {
  if (typeof requestAnimationFrame !== "function") return Promise.resolve();
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}
