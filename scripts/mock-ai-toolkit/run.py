// Mock of ostris/ai-toolkit's `run.py` for tests: JavaScript, started as `node run.py <config.yaml>`
// (Settings › Local: program `node`, folder scripts/mock-ai-toolkit). It reads the config Ecru wrote,
// checks the dataset (images + captions with the trigger word), prints a tqdm bar to stderr with CR
// redraws like ai-toolkit, writes a step checkpoint and sample images halfway (ai-toolkit's names)
// and <training_folder>/<name>/<name>.safetensors at the end.
// Trigger word `fail` exits with an error; `slow` takes a few seconds (to test Stop).
const fs = require("node:fs");
const path = require("node:path");

const text = fs.readFileSync(process.argv[2], "utf8");
const value = (key) => {
  const m = text.match(new RegExp(`^\\s*-?\\s*${key}:\\s*(.+)$`, "m"));
  if (!m) throw new Error(`config has no ${key}`);
  return m[1].trim().replace(/^'(.*)'$/, "$1").replace(/''/g, "'");
};
const name = value("name");
const folder = value("training_folder");
const dataset = value("folder_path");
const trigger = value("trigger_word");
const steps = Number(value("steps"));
const images = fs.readdirSync(dataset).filter((f) => /\.(png|jpe?g)$/.test(f));
for (const img of images) {
  const caption = fs.readFileSync(path.join(dataset, img.replace(/\.\w+$/, ".txt")), "utf8");
  if (!caption.startsWith(trigger)) throw new Error(`caption of ${img} lacks the trigger word`);
}
process.stdout.write(`Running 1 process\nLoading model\n${images.length} images found\n`);
if (trigger === "fail") {
  process.stderr.write("torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.00 GiB\n");
  process.exit(1);
}
const total = Math.min(steps, 20);
const out = path.join(folder, name);
const weights = () => {
  const head = Buffer.from(JSON.stringify({ __metadata__: { ss_output_name: name } }));
  const len = Buffer.alloc(8);
  len.writeBigUInt64LE(BigInt(head.length));
  return Buffer.concat([len, head]);
};
const step9 = (s) => String(s).padStart(9, "0");
const save = (s) => {
  fs.mkdirSync(path.join(out, "samples"), { recursive: true });
  for (const i of [0, 1])
    fs.writeFileSync(path.join(out, "samples", `${Date.now()}_${step9(s)}_${i}.jpg`), "jpg");
  if (s < total) fs.writeFileSync(path.join(out, `${name}_${step9(s)}.safetensors`), weights());
};
let step = 0;
const tick = () => {
  step++;
  const pct = Math.round((step / total) * 100);
  process.stderr.write(`\r${name}: ${String(pct).padStart(3)}%|${"█".repeat(pct / 10)}| ${step}/${total} [00:0${step % 10}<00:01, lr: 1.0e-04 loss: 3.456e-01]`);
  if (step === Math.floor(total / 2) || step === total) save(step);
  if (step < total) return setTimeout(tick, trigger === "slow" ? 400 : 20);
  fs.writeFileSync(path.join(out, `${name}.safetensors`), weights());
  process.stderr.write("\nSaved\n");
};
tick();
