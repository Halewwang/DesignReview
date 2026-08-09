import React from "react";

function normalizedDepth(value: number, minimum: number) {
  if (!Number.isFinite(value)) return minimum;
  return Math.max(minimum, Math.min(4, Math.round(value)));
}

export function VisDepthGuides({ depth, nextDepth }: { depth: number; nextDepth: number }) {
  const guideCount = normalizedDepth(depth, 1);
  const followingDepth = normalizedDepth(nextDepth, 0);

  return (
    <span className="vis-depth-guides" aria-hidden="true">
      {Array.from({ length: guideCount }, (_, index) => {
        const guideDepth = index + 1;
        const classes = [
          "vis-depth-guide",
          guideDepth === guideCount ? "is-terminal" : "",
          followingDepth >= guideDepth ? "continues" : ""
        ].filter(Boolean).join(" ");

        return <i className={classes} key={guideDepth} />;
      })}
    </span>
  );
}
