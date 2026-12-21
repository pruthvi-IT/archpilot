export const severities = ["info", "low", "medium", "high", "critical"] as const;
export type Severity = typeof severities[number];
export const categories = ["confirmed", "advisory"] as const;
export type Category = typeof categories[number];

function rule(category: Category, severity: Severity, confidence: number, impact: string, recommendation: string) {
  return { category, severity, confidence, impact, recommendation };
}

export const rules = {
  "AP001": rule("confirmed", "high", 1, "A direct dependency violates the configured layer direction.", "Depend on a contract in an allowed layer and wire the implementation at the composition root."),
  "AP002": rule("confirmed", "high", 1, "Presentation declares a dependency that crosses the configured domain boundary.", "Invoke the domain entry point and inject its implementation outside presentation."),
  "AP003": rule("confirmed", "high", 1, "These files form a cycle in the unconditional import/export graph.", "Break the cycle by extracting a shared contract or reversing one dependency."),
  "AP004": rule("confirmed", "high", 1, "These features form a cycle in the unconditional import/export graph.", "Define one direction through public feature APIs or extract a shared contract."),
  "AP005": rule("confirmed", "medium", 1, "A direct dependency crosses a feature boundary without a policy allowance.", "Route the dependency through an approved feature boundary or document a narrow exception."),
  "AP006": rule("confirmed", "high", 0.95, "A policy-identified repository implementation is exposed to domain or presentation.", "Move concrete repository wiring to the composition root and use a domain contract."),
  "AP007": rule("confirmed", "medium", 1, "Declared direct dependency fan-out exceeds the configured limit.", "Review the direct dependencies and split unrelated responsibilities."),
  "AP008": rule("confirmed", "medium", 1, "The measured class source span exceeds the configured limit.", "Extract cohesive responsibilities or adjust the threshold if the span is justified."),
  "AP009": rule("confirmed", "medium", 1, "The measured function or method source span exceeds the configured limit.", "Split the operation into named steps with independently testable behavior."),
  "AP010": rule("confirmed", "medium", 0.95, "The measured Flutter-style widget class span exceeds the configured limit.", "Extract smaller widgets or move coordination to a dedicated component."),
  "AP011": rule("confirmed", "high", 0.95, "A widget file directly imports a policy-identified networking or persistence dependency.", "Call an injected domain/presentation API instead of importing infrastructure here."),
  "AP101": rule("advisory", "low", 0.7, "Matching token bodies may indicate duplicated behavior; equivalence is not proven.", "Review the two bodies together and extract only genuinely shared behavior."),
  "AP102": rule("advisory", "medium", 0.55, "Branching combined with arithmetic in a widget method may indicate business logic, but may also be UI logic.", "Review the expression; move business decisions to a domain operation if warranted."),
  "AP103": rule("advisory", "low", 0.55, "A small forwarding class may be indirection without behavior; it might still be a useful boundary.", "Check its consumers, test seams, and migration role before removing the abstraction."),
  "AP104": rule("advisory", "low", 0.65, "Combined widget construction and branching signals may make the build method hard to follow.", "Review whether extracting branches or smaller widgets would improve readability.")
} as const;

export type RuleId = keyof typeof rules;
export const ruleIds = Object.keys(rules) as RuleId[];
export const defaultThresholds = { fanOut: 12, classLines: 220, functionLines: 70, widgetLines: 150,
  duplicateTokens: 30, businessBranches: 2, widgetConstructors: 12, widgetBranches: 3 };
export type Thresholds = typeof defaultThresholds;