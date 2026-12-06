// Stand-ins for the tools a musubi-tuner pod script calls (git, pip, hf, python, accelerate), so
// `bash <script>` runs in the mock RunPod without a GPU: downloads create empty files, caching prints
// a bar, `accelerate launch …train_network.py` prints musubi's "steps:" bar and writes the LoRA.
// Output name `fail` exits like an out-of-memory run.
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
const tool = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const positional = args.filter((a) => !a.startsWith("-"));
if (tool === "git" && positional[0] === "clone") {
  fs.mkdirSync(path.join(positional[2], "src", "musubi_tuner"), { recursive: true });
} else if (tool === "hf" && args[0] === "download") {
  const dir = opt("--local-dir") ?? ".";
  for (const f of args.slice(2).filter((a) => !a.startsWith("--") && a !== dir)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), "");
  }
} else if (tool === "python" && /cache/.test(args[0] ?? "")) {
  if (!opt("--dataset_config")) throw new Error("--dataset_config missing");
  process.stderr.write("caching: 100%|██████████| 2/2 [00:00<00:00]\n");
} else if (tool === "accelerate") {
  const script = args.find((a) => a.endsWith("_train_network.py"));
  if (!script) throw new Error("no train script");
  const name = opt("--output_name");
  const out = opt("--output_dir");
  if (!opt("--network_module") || !out || !name) throw new Error("network/output args missing");
  if (name === "fail") {
    process.stderr.write("torch.OutOfMemoryError: CUDA out of memory\n");
    process.exit(1);
  }
  const total = Math.min(Number(opt("--max_train_steps")) || 20, 20);
  let step = 0;
  const tick = () => {
    step++;
    process.stderr.write(
      `\rsteps: ${Math.round((step / total) * 100)}%|█| ${step}/${total} [00:01<00:01, avr_loss=0.1]`,
    );
    if (step < total) return setTimeout(tick, name === "slow" ? 400 : 20);
    const head = Buffer.from(
      JSON.stringify({ __metadata__: { ss_network_module: opt("--network_module") } }),
    );
    const len = Buffer.alloc(8);
    len.writeBigUInt64LE(BigInt(head.length));
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, `${name}.safetensors`), Buffer.concat([len, head]));
    process.stderr.write("\nsaving checkpoint\n");
  };
  tick();
}
