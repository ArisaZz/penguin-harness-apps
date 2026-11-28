import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

type Round = {
  round: number;
  label: string;
  hypothesis: string;
  phase: "m4" | "precision" | "generalization" | "frozen";
  method: string;
  reason: string;
  change: string;
  fold: string;
  relative_baseline: number;
  relative_score: number | null;
  parent_variant: string | null;
  parent_commit: string | null;
  candidate_variant: string;
  parent_score: number | null;
  candidate_score: number;
  ATE: number;
  RotErr: number;
  RPE: number;
  latency: number;
  decision: "保留" | "淘汰" | "验收";
  commit: string;
  split: string;
  clips: number;
};

const local = (path: string) =>
  fileURLToPath(new URL(path, import.meta.url).href);

it("matches every evolution number to the parent and candidate scoreboard records", () => {
  const snapshot = readFileSync(local("./fixtures/scoreboard.csv"), "utf8");
  const workspace = local("../../../../runs/scoreboard.csv");
  if (existsSync(workspace)) {
    expect(readFileSync(workspace, "utf8").replaceAll("\r\n", "\n")).toBe(
      snapshot.replaceAll("\r\n", "\n"),
    );
  }
  const [header, ...lines] = snapshot.trimEnd().split(/\r?\n/);
  const fields = header.split(",");
  const scores = lines.map((line) =>
    Object.fromEntries(
      line.split(",").map((value, index) => [fields[index], value]),
    ),
  );
  const rounds: Round[] = JSON.parse(
    readFileSync(local("../docs/evolution.json"), "utf8"),
  );
  expect(rounds.filter(({ phase }) => phase === "m4")).toHaveLength(5);
  expect(rounds.filter(({ phase }) => phase === "precision")).toHaveLength(5);
  expect(
    rounds.filter(({ phase }) => phase === "generalization").length,
  ).toBeGreaterThanOrEqual(5);
  expect(
    rounds.filter(
      ({ phase, split }) => phase === "frozen" && split === "holdout-v4",
    ),
  ).toHaveLength(2);
  expect(
    rounds
      .filter(({ phase }) => phase === "frozen")
      .every(
        ({ split, decision }) =>
          split.startsWith("holdout") && decision === "验收",
      ),
  ).toBe(true);

  expect(
    rounds
      .filter(
        ({ phase, split }) => phase === "frozen" && split === "holdout-v5",
      )
      .map(({ candidate_variant }) => candidate_variant),
  ).toEqual(["candidate/views-review", "candidate/movie"]);

  const baselines = new Map<string, number>();
  for (const [index, round] of rounds.entries()) {
    expect(round.round).toBe(index + 1);
    expect(round.hypothesis).not.toBe("");
    const lookup = (variant: string, commit: string) => {
      const matches = scores.filter(
        (row) =>
          row.variant === variant &&
          row.git_sha === commit &&
          row.split === round.split &&
          Number(row.clips) === round.clips,
      );
      expect(matches, round.label).toHaveLength(1);
      return matches[0];
    };
    const candidate = lookup(round.candidate_variant, round.commit);
    expect(round.candidate_score).toBeCloseTo(Number(candidate.score), 10);
    const score =
      100 / (round.ATE + 0.001) +
      10 / (round.RotErr + 0.001) +
      10 / (round.RPE + 0.001) -
      Math.log(round.latency);
    expect(round.candidate_score).toBeCloseTo(score, 10);
    expect(round.method).not.toBe("");
    expect(round.change).not.toBe("");
    const entry =
      round.phase === "frozen"
        ? round.candidate_variant.split("/").at(-1)
        : null;
    const fold = [round.split, round.clips, entry].filter(Boolean).join("/");
    expect(round.fold).toBe(fold);
    if (!baselines.has(fold)) {
      baselines.set(fold, round.parent_score ?? Number(candidate.score));
    }
    const baseline = baselines.get(fold)!;
    expect(round.relative_baseline).toBeCloseTo(baseline, 10);
    if (baseline !== 0) {
      expect(round.relative_score).toBeCloseTo(
        1 + (Number(candidate.score) - baseline) / Math.abs(baseline),
        10,
      );
    } else {
      expect(round.relative_score).toBe(
        Number(candidate.score) === 0 ? 1 : null,
      );
    }
    if (round.parent_variant && round.parent_commit)
      expect(round.parent_score).toBeCloseTo(
        Number(lookup(round.parent_variant, round.parent_commit).score),
        10,
      );
    else expect(round.phase).toBe("frozen");
    for (const key of ["ATE", "RotErr", "RPE", "latency"] as const) {
      expect(round[key], `${round.label} ${key}`).toBe(Number(candidate[key]));
    }
    if (round.decision === "淘汰") expect(round.reason).not.toBe("");
  }
});
