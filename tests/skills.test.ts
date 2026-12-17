import { describe, expect, it } from "vitest";
import { SkillRegistry } from "@future-agi/omega-core";
import { scaffoldSkills } from "../skills.js";
import agent from "../omega.agent.json" with { type: "json" };

describe("generated skills", () => {
  it("supplies every skill declared by the agent to a real registry", () => {
    expect(scaffoldSkills.map(skill => skill.name)).toEqual(agent.skills);
    const registry = new SkillRegistry();
    for (const skill of scaffoldSkills) {
      expect(() => registry.register(skill)).not.toThrow();
      expect(skill.version).toBe("0.0.0-omega-init");
      expect(skill.metadata).toEqual({ source: "omega init", preview: true });
      expect(skill.instructions).toContain("not as reviewed policy");
      expect(skill.instructions).toContain("use only the tools this agent declares");
      expect(skill.instructions).toContain("cite the evidence each returns");
    }
  });
});
