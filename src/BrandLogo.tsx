export function BrandLogo({
  variant,
  decorative = false,
  className = ""
}: {
  variant: "emblem" | "wordmark";
  decorative?: boolean;
  className?: string;
}) {
  const emblem = variant === "emblem";
  return (
    <img
      className={`brand-logo brand-logo--${variant} ${className}`.trim()}
      src={emblem ? "/brand/emke-emblem.jpg" : "/brand/emke-wordmark.png"}
      alt={decorative ? "" : "EMKE"}
      draggable={false}
    />
  );
}
