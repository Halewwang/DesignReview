import { describe, expect, it } from "vitest";
import { normalizeAiReview, toReviewIssue } from "../server/services/aiReview.js";
import { normalizeAiAnnotation } from "../src/shared/annotationIntegrity.js";

describe("AI annotation integrity", () => {
  const dimensionScores = {
    brand_consistency: { score: 22, max_score: 25, comment: "ok" },
    layout_standard: { score: 21, max_score: 25, comment: "ok" },
    ecommerce_expression: { score: 20, max_score: 25, comment: "ok" },
    delivery_standard: { score: 14, max_score: 15, comment: "ok" },
    design_system_discipline: { score: 9, max_score: 10, comment: "ok" }
  };

  it.each([
    ["missing confidence", { type: "rect", x_percent: 10, y_percent: 20, width_percent: 30, height_percent: 12 }],
    ["low confidence", { type: "rect", x_percent: 10, y_percent: 20, width_percent: 30, height_percent: 12, confidence: 0.79 }],
    ["missing x", { type: "rect", y_percent: 20, width_percent: 30, height_percent: 12, confidence: 0.8 }],
    ["missing y", { type: "rect", x_percent: 10, width_percent: 30, height_percent: 12, confidence: 0.8 }],
    ["missing rect width", { type: "rect", x_percent: 10, y_percent: 20, height_percent: 12, confidence: 0.8 }],
    ["missing rect height", { type: "rect", x_percent: 10, y_percent: 20, width_percent: 30, confidence: 0.8 }],
    ["missing point x", { type: "point", y_percent: 20, confidence: 0.8 }],
    ["missing point y", { type: "point", x_percent: 10, confidence: 0.8 }],
    ["unknown type", { type: "circle", x_percent: 10, y_percent: 20, confidence: 0.8 }],
    ["NaN coordinate", { type: "point", x_percent: Number.NaN, y_percent: 20, confidence: 0.8 }],
    ["infinite coordinate", { type: "point", x_percent: 10, y_percent: Number.POSITIVE_INFINITY, confidence: 0.8 }],
    ["negative width", { type: "rect", x_percent: 10, y_percent: 20, width_percent: -1, height_percent: 12, confidence: 0.8 }],
    ["zero height", { type: "rect", x_percent: 10, y_percent: 20, width_percent: 30, height_percent: 0, confidence: 0.8 }],
    ["out-of-range x", { type: "point", x_percent: 101, y_percent: 20, confidence: 0.8 }],
    ["out-of-range confidence", { type: "point", x_percent: 10, y_percent: 20, confidence: 1.01 }],
    ["rectangle crossing the right edge", { type: "rect", x_percent: 90, y_percent: 20, width_percent: 20, height_percent: 12, confidence: 0.9 }],
    ["rectangle crossing the bottom edge", { type: "rect", x_percent: 10, y_percent: 95, width_percent: 30, height_percent: 12, confidence: 0.9 }],
    ["center rectangle crossing the top edge", { type: "rect", cx: 0.5, cy: 0.02, width: 0.2, height: 0.1, coordinate_origin: "center", confidence: 0.9 }],
    ["known generated placeholder", { type: "rect", x_percent: 50, y_percent: 30, width_percent: 20, height_percent: 12, confidence: 0.8 }]
  ])("rejects %s instead of inventing a marker", (_name, annotation) => {
    expect(normalizeAiAnnotation(annotation)).toBeUndefined();
  });

  it("accepts an explicit confidence-0.8 rectangle", () => {
    expect(normalizeAiAnnotation({
      type: "rect",
      x_percent: 10,
      y_percent: 20,
      width_percent: 30,
      height_percent: 12,
      confidence: 0.8
    })).toEqual({
      type: "rect",
      xPercent: 10,
      yPercent: 20,
      widthPercent: 30,
      heightPercent: 12,
      confidence: 0.8,
      source: "ai"
    });
  });

  it("normalizes explicit center-origin fractions only after every required field is valid", () => {
    expect(normalizeAiAnnotation({
      type: "rect",
      cx: 0.5,
      cy: 0.4,
      width: 0.2,
      height: 0.1,
      coordinate_origin: "center",
      confidence: 0.9
    })).toEqual({
      type: "rect",
      xPercent: 40,
      yPercent: 35,
      widthPercent: 20,
      heightPercent: 10,
      confidence: 0.9,
      source: "ai"
    });
  });

  it("keeps an explicit point without fabricating rectangle dimensions", () => {
    expect(normalizeAiAnnotation({ type: "point", x_percent: 25, y_percent: 75, confidence: 0.95 })).toEqual({
      type: "point",
      xPercent: 25,
      yPercent: 75,
      confidence: 0.95,
      source: "ai"
    });
  });

  it("treats explicit *_percent fields as percentages even at the one-percent boundary", () => {
    expect(normalizeAiAnnotation({ type: "point", x_percent: 1, y_percent: 1, confidence: 0.8 })).toMatchObject({
      xPercent: 1,
      yPercent: 1
    });
  });

  it("keeps issue text while removing incomplete geometry from the stored issue", () => {
    const issue = toReviewIssue({
      title: "CTA remains unclear",
      type: "电商表达",
      severity: "中等",
      description: "Keep this evidence even when the marker is unsafe.",
      suggestion: "Strengthen the CTA.",
      annotation_suggestion: {
        type: "rect",
        y_percent: 20,
        width_percent: 30,
        height_percent: 12,
        confidence: 0.9
      }
    }, "task_1", "result_1");

    expect(issue).toMatchObject({
      title: "CTA remains unclear",
      description: "Keep this evidence even when the marker is unsafe.",
      suggestion: "Strengthen the CTA."
    });
    expect(issue.annotationSuggestion).toBeUndefined();
  });

  it("keeps a valid AI issue when only its annotation geometry is out of range", () => {
    const review = normalizeAiReview({
      total_score: 86,
      dimension_scores: dimensionScores,
      issues: [{
        title: "Keep this issue",
        type: "电商表达",
        severity: "中等",
        description: "The issue remains useful without a marker.",
        suggestion: "Revise the CTA.",
        annotation_suggestion: {
          type: "rect",
          x_percent: 130,
          y_percent: 20,
          width_percent: 30,
          height_percent: 12,
          confidence: 0.9
        }
      }]
    });

    expect(review.issues[0]).toMatchObject({
      title: "Keep this issue",
      description: "The issue remains useful without a marker."
    });
    expect(review.issues[0].annotation_suggestion).toBeUndefined();
  });
});
