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
const history = JSON.parse(
  await readFile(new URL("docs/evolution.json", camera), "utf8"),
);
const chartEnd = history.timeline.findIndex(
  (row) => row.kind === "round" && row.round === 37,
);
if (chartEnd < 0) throw new Error("Experiment history is missing round 37");
await writeFile(
  new URL("workbenches/camera-trajectory/ui/evolution.json", camera),
  JSON.stringify({
    ...history,
    timeline: history.timeline.slice(0, chartEnd + 1),
  }),
);
for (const file of [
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
// This directory is generated and older builds may still contain retired solvers.
const cameraTools = new URL("workbenches/camera-trajectory/tools/", camera);
await rm(cameraTools, { recursive: true, force: true });
await mkdir(cameraTools, { recursive: true });
for (const file of [
  "blender_export.py",
  "check_environment.py",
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
