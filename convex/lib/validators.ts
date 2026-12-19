import { v, type Infer } from "convex/values";

export const TOOL_CATEGORIES = [
  "power_tools",
  "hand_tools",
  "garden",
  "kitchen",
  "camping",
  "cleaning",
  "other",
] as const;

export const TOOL_CONDITIONS = ["like_new", "good", "fair", "worn"] as const;

export const toolCategory = v.union(...TOOL_CATEGORIES.map((c) => v.literal(c)));
export const toolCondition = v.union(...TOOL_CONDITIONS.map((c) => v.literal(c)));

export const loanStatus = v.union(
  v.literal("requested"),
  v.literal("approved"),
  v.literal("declined"),
  v.literal("cancelled"),
  v.literal("returned"),
);

export const role = v.union(v.literal("user"), v.literal("admin"));

export type ToolCategory = Infer<typeof toolCategory>;
export type ToolCondition = Infer<typeof toolCondition>;
export type LoanStatus = Infer<typeof loanStatus>;
export type Role = Infer<typeof role>;

export const LIMITS = {
  toolName: 80,
  description: 500,
  message: 300,
  // Nobody needs a neighbour's drill for a quarter.
  maxLoanDays: 30,
  // How far ahead someone can book.
  maxDaysAhead: 90,
} as const;
