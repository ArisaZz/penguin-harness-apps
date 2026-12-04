/** Install the shared desk sources beside each standalone workbench before it is packed. */
import { copyFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";

const shared = new URL("./", import.meta.url);
const deskApps = [
  "action-minutes",
  "camera-trajectory",
  "daily-draw",
  "fridge-keeper",
  "party-charades",
  "tabletop-desk",
];
for (const slug of deskApps) {
  const target = new URL(`../../plugins/${slug}/workbenches/${slug}/`, shared);
  for (const file of ["desk-kit.ts", "ui/desk-kit.js", "ui/desk-kit.css"]) {
    await copyFile(
      new URL(file.split("/").at(-1), shared),
      new URL(file, target),
    );
  }
}

const camera = new URL("../../plugins/camera-trajectory/", shared);
for (const file of [
  "evolution.json",
  "pelvis-trials.json",
  "pelvis-convergence.svg",
  "pelvis-heading.json",
  "pelvis-inclination.json",
  "pelvis-recovery.json",
  "pelvis-reacquire.json",
]) {
  await copyFile(
    new URL("docs/" + file, camera),
    new URL("workbenches/camera-trajectory/ui/" + file, camera),
  );
}
// The experiment chart ends at the final pelvis-relative solver with ground assistance.
const replay = JSON.parse(
  await readFile(new URL("docs/archive/evolution-replay.json", camera), "utf8"),
);
const pelvisStages = {};
for (const id of [
  "baseline",
  "crossing",
  "ice",
  "occlusion",
  "head",
  "heading",
  "fusion",
  "distant",
  "follow",
]) {
  const stage = replay.stages[id];
  if (!stage) throw new Error("Missing archived pelvis stage: " + id);
  pelvisStages[id] = stage;
}
await writeFile(
  new URL("workbenches/camera-trajectory/ui/pelvis-history.json", camera),
  JSON.stringify({ clips: replay.clips, stages: pelvisStages }) + "\n",
);
// This directory is generated and older builds may still contain retired solvers.
const cameraTools = new URL("workbenches/camera-trajectory/tools/", camera);
await rm(cameraTools, { recursive: true, force: true });
await mkdir(cameraTools, { recursive: true });
for (const file of [
  "blender_export.py",
  "verify_trajectory.py",
  "decode_video.py",
  "pelvis_solver.py",
  "pose_crop.py",
  "body_view.py",
  "heading.py",
  "body_evidence.py",
  "inclination.py",
  "head_view.py",
  "human_heading.py",
  "subject_track.py",
  "stationary_root.py",
  "edge_pass.py",
  "scene_vertical.py",
  "background_motion.py",
  "ground_camera.py",
  "fixed_floor.py",
  "ground_solver.py",
  "ground_fusion.py",
  "registered_subject.py",
  "world_motion.py",
  "floor_lattice.py",
  "requirements.txt",
]) {
  await copyFile(new URL("tools/" + file, camera), new URL(file, cameraTools));
}
await cp(new URL("tools/weights/", camera), new URL("weights/", cameraTools), {
  recursive: true,
});
