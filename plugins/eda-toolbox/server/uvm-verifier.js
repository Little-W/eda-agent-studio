import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const PREFIX_RE = /^[a-z][a-z0-9_]*$/;
const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function validateUvmParams({ prefix, dutTop, tbTop, clock, reset, clockPeriodNs }) {
  if (!PREFIX_RE.test(prefix)) {
    throw new Error(`Invalid UVM prefix '${prefix}': must match /^[a-z][a-z0-9_]*$/`);
  }
  if (!IDENT_RE.test(dutTop)) {
    throw new Error(`Invalid DUT top '${dutTop}': must be a valid Verilog identifier`);
  }
  if (tbTop && !IDENT_RE.test(tbTop)) {
    throw new Error(`Invalid TB top '${tbTop}': must be a valid Verilog identifier`);
  }
  if (!IDENT_RE.test(clock)) {
    throw new Error(`Invalid clock signal '${clock}': must be a valid Verilog identifier`);
  }
  if (!IDENT_RE.test(reset)) {
    throw new Error(`Invalid reset signal '${reset}': must be a valid Verilog identifier`);
  }
  if (!Number.isFinite(clockPeriodNs) || clockPeriodNs <= 0) {
    throw new Error(`Invalid clockPeriodNs '${clockPeriodNs}': must be a positive number`);
  }
}

async function copyAndSubstitute(srcDir, destDir, replacements, createdFiles, rootDest) {
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "__pycache__" || entry.name === ".DS_Store") continue;
    let outName = entry.name;
    for (const [token, val] of Object.entries(replacements)) {
      outName = outName.replaceAll(token, val);
    }
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(destDir, outName);
    if (entry.isDirectory()) {
      await copyAndSubstitute(srcPath, dstPath, replacements, createdFiles, rootDest);
    } else if (entry.isFile()) {
      let text = await readFile(srcPath, "utf8");
      for (const [token, val] of Object.entries(replacements)) {
        text = text.replaceAll(token, val);
      }
      await writeFile(dstPath, text, "utf8");
      createdFiles.push(relative(rootDest, dstPath).split(sep).join("/"));
    }
  }
}

async function collectFiles(dir, rootDir, out = []) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectFiles(full, rootDir, out);
    } else if (entry.isFile()) {
      out.push(relative(rootDir, full).split(sep).join("/"));
    }
  }
  return out;
}

/**
 * Instantiate the bundled UVM verification environment into destDir.
 * Uses bundled instantiate.py when python3 is available, with pure-JS fallback.
 * @param {{
 *   templateRoot: string;
 *   destDir: string;
 *   prefix: string;
 *   dutTop: string;
 *   tbTop?: string;
 *   clock?: string;
 *   reset?: string;
 *   clockPeriodNs?: number;
 *   rtlFiles?: string[];
 * }} options
 */
export async function generateUvmEnvironment({
  templateRoot,
  destDir,
  prefix,
  dutTop,
  tbTop,
  clock = "clk",
  reset = "rst_n",
  clockPeriodNs = 10,
  rtlFiles = [],
}) {
  const effectiveTbTop = tbTop || `${prefix}_tb`;
  validateUvmParams({
    prefix,
    dutTop,
    tbTop: effectiveTbTop,
    clock,
    reset,
    clockPeriodNs,
  });

  const scriptPath = join(templateRoot, "scripts", "instantiate.py");
  let engine = "js-fallback";
  let createdFiles = [];

  try {
    await stat(scriptPath);
    await execFileAsync(
      "python3",
      [
        scriptPath,
        "--dest",
        destDir,
        "--prefix",
        prefix,
        "--dut-top",
        dutTop,
        "--tb-top",
        effectiveTbTop,
        "--clock",
        clock,
        "--reset",
        reset,
        "--clock-period-ns",
        String(clockPeriodNs),
      ],
      { timeout: 30_000 },
    );
    engine = "instantiate.py";
    createdFiles = await collectFiles(destDir, destDir);
  } catch {
    const replacements = {
      __PREFIX__: prefix,
      __DUT_TOP__: dutTop,
      __TB_TOP__: effectiveTbTop,
      __CLOCK__: clock,
      __RESET__: reset,
      __CLOCK_PERIOD_NS__: String(clockPeriodNs),
    };
    await copyAndSubstitute(templateRoot, destDir, replacements, createdFiles, destDir);
  }

  if (rtlFiles.length > 0) {
    const rtlFilelistPath = join(destDir, "vcs_com", "rtl.f");
    const header = [
      `// Auto-populated RTL filelist for DUT top '${dutTop}'`,
      ...rtlFiles.map((f) => String(f).trim()).filter(Boolean),
      "",
    ].join("\n");
    await mkdir(join(destDir, "vcs_com"), { recursive: true });
    await writeFile(rtlFilelistPath, header, "utf8");
    if (!createdFiles.includes("vcs_com/rtl.f")) createdFiles.push("vcs_com/rtl.f");
  }

  createdFiles.sort();
  return {
    destDir,
    engine,
    prefix,
    dutTop,
    tbTop: effectiveTbTop,
    clock,
    reset,
    clockPeriodNs,
    fileCount: createdFiles.length,
    files: createdFiles,
    keyFiles: {
      interface: `tb/${prefix}_if.sv`,
      testbench: `tb/${prefix}_tb.sv`,
      driver: `env/agent/${prefix}_driver.sv`,
      monitor: `env/agent/${prefix}_monitor.sv`,
      smokeTest: `seq_lib/${prefix}_smoke_test.sv`,
      rtlFilelist: "vcs_com/rtl.f",
      verifFilelist: "vcs_com/verif.f",
    },
    nextSteps: [
      `Connect ${dutTop} ports in tb/${prefix}_if.sv and tb/${prefix}_tb.sv.`,
      `Implement protocol drive/sample logic in env/agent/${prefix}_driver.sv and ${prefix}_monitor.sv.`,
      `Run simulation (VCS / Verilator / iverilog) and pass the log + VCD to eda_uvm_analyze_log & eda_waveform_trace.`,
    ],
  };
}

/**
 * Analyze a UVM or RTL simulation log (VCS, Xcelium, Questa, Verilator, iverilog/vvp).
 */
export function analyzeUvmLog(logText, { file = "simulation.log", vcdPath = null } = {}) {
  const lines = String(logText ?? "").split(/\r?\n/);

  const counts = {
    info: 0,
    warning: 0,
    error: 0,
    fatal: 0,
    assertionsFailed: 0,
    mismatches: 0,
  };
  let summaryCounts = null;
  let inSummary = false;

  const coverage = {
    functional: null,
    line: null,
    toggle: null,
    branch: null,
    assertion: null,
  };

  const findings = [];
  const suggestedSignals = new Set();
  let firstFailureTimeNs = null;
  let findingCounter = 0;

  const recordFailureTime = (t) => {
    if (Number.isFinite(t) && (firstFailureTimeNs === null || t < firstFailureTimeNs)) {
      firstFailureTimeNs = t;
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const line = lines[i];

    if (/---\s*UVM Report Summary\s*---/i.test(line)) {
      inSummary = true;
      summaryCounts = { info: null, warning: null, error: null, fatal: null };
      continue;
    }
    if (inSummary && summaryCounts) {
      const mInfo = line.match(/UVM_INFO\s*:\s*(\d+)/);
      const mWarn = line.match(/UVM_WARNING\s*:\s*(\d+)/);
      const mErr = line.match(/UVM_ERROR\s*:\s*(\d+)/);
      const mFatal = line.match(/UVM_FATAL\s*:\s*(\d+)/);
      if (mInfo) summaryCounts.info = Number.parseInt(mInfo[1], 10);
      if (mWarn) summaryCounts.warning = Number.parseInt(mWarn[1], 10);
      if (mErr) summaryCounts.error = Number.parseInt(mErr[1], 10);
      if (mFatal) summaryCounts.fatal = Number.parseInt(mFatal[1], 10);
      if (line.trim() === "" && summaryCounts.fatal !== null) inSummary = false;
      continue;
    }

    // Standard UVM message:
    // UVM_ERROR tb/dut_scb.sv(45) @ 120ns: uvm_test_top.env.scb [SCB_ERR] Data mismatch on signal=out_data
    const uvmMatch = line.match(
      /^(UVM_INFO|UVM_WARNING|UVM_ERROR|UVM_FATAL)\s+(?:([^\s(]+)\((\d+)\)\s+)?@\s*([\d.]+)\s*(ps|ns|us|fs)?\s*:\s*([^\[]+)\[([^\]]+)\]\s*(.*)$/,
    );
    if (uvmMatch) {
      const level = uvmMatch[1];
      const sourceFile = uvmMatch[2] || null;
      const sourceLine = uvmMatch[3] ? Number.parseInt(uvmMatch[3], 10) : null;
      const rawTime = Number.parseFloat(uvmMatch[4]);
      const unit = (uvmMatch[5] || "ns").toLowerCase();
      const timeNs = unit === "ps" ? rawTime / 1000 : unit === "us" ? rawTime * 1000 : rawTime;
      const component = uvmMatch[6].trim();
      const msgId = uvmMatch[7].trim();
      const detail = uvmMatch[8].trim();

      if (level === "UVM_INFO") counts.info += 1;
      else if (level === "UVM_WARNING") counts.warning += 1;
      else if (level === "UVM_ERROR") counts.error += 1;
      else if (level === "UVM_FATAL") counts.fatal += 1;

      if (level === "UVM_ERROR" || level === "UVM_FATAL" || level === "UVM_WARNING") {
        if (level !== "UVM_WARNING") recordFailureTime(timeNs);
        const sigMatch = detail.match(
          /(?:signal|port|output|reg|wire)\s*[=:]\s*['"]?([a-zA-Z_][a-zA-Z0-9_]*)['"]?/i,
        );
        if (sigMatch) suggestedSignals.add(sigMatch[1]);
        findingCounter += 1;
        findings.push({
          id: `uvm-${findingCounter}`,
          category: "uvm",
          severity: level === "UVM_WARNING" ? "warning" : "error",
          level,
          title: `${level} [${msgId}] @ ${uvmMatch[4]}${uvmMatch[5] || "ns"}`,
          detail: `${component}: ${detail}`,
          timeNs,
          component,
          messageId: msgId,
          file: sourceFile || file,
          lineNumber: sourceLine || lineNo,
          logLineNumber: lineNo,
        });
      }
      continue;
    }

    // SVA / $error / assertion failure
    if (/(?:Assertion|SVA)\s+.*(?:failed|error)|\$error\b/i.test(line)) {
      counts.assertionsFailed += 1;
      const tMatch = line.match(/(?:@|at\s+time)\s*([\d.]+)\s*(ps|ns|us)?/i);
      const timeNs = tMatch ? Number.parseFloat(tMatch[1]) : null;
      if (timeNs !== null) recordFailureTime(timeNs);
      const locMatch = line.match(/([a-zA-Z0-9_./-]+\.(?:sv|svh|v)):(\d+)/);
      findingCounter += 1;
      findings.push({
        id: `sva-${findingCounter}`,
        category: "assertion",
        severity: "error",
        level: "ASSERTION_FAIL",
        title: `SVA / Assertion failure${timeNs !== null ? ` @ ${timeNs}ns` : ""}`,
        detail: line.trim(),
        timeNs,
        file: locMatch ? locMatch[1] : file,
        lineNumber: locMatch ? Number.parseInt(locMatch[2], 10) : lineNo,
        logLineNumber: lineNo,
      });
      continue;
    }

    // VerilogEval / Icarus Verilog mismatch line
    const mismatchMatch = line.match(
      /Output\s+'([^']+)'\s+has\s+(\d+)\s+mismatches?\.?\s*(?:First mismatch occurred at time\s+(\d+))?/i,
    );
    if (mismatchMatch) {
      const sig = mismatchMatch[1];
      const count = Number.parseInt(mismatchMatch[2], 10);
      const t = mismatchMatch[3] ? Number.parseInt(mismatchMatch[3], 10) : null;
      counts.mismatches += count;
      suggestedSignals.add(sig);
      if (t !== null) recordFailureTime(t);
      findingCounter += 1;
      findings.push({
        id: `sim-mismatch-${findingCounter}`,
        category: "waveform_mismatch",
        severity: "error",
        level: "MISMATCH",
        title: `Output '${sig}' mismatch (${count} samples${t !== null ? `, first @ ${t}` : ""})`,
        detail: line.trim(),
        timeNs: t,
        file,
        lineNumber: lineNo,
        logLineNumber: lineNo,
      });
      continue;
    }

    // Coverage extraction
    const funcCov = line.match(/Functional\s+Coverage\s*[:=]\s*([\d.]+)\s*%/i);
    if (funcCov) coverage.functional = Number.parseFloat(funcCov[1]);
    const lineCov = line.match(/Line\s+Coverage\s*[:=]\s*([\d.]+)\s*%/i);
    if (lineCov) coverage.line = Number.parseFloat(lineCov[1]);
    const toggleCov = line.match(/Toggle\s+Coverage\s*[:=]\s*([\d.]+)\s*%/i);
    if (toggleCov) coverage.toggle = Number.parseFloat(toggleCov[1]);
    const branchCov = line.match(/Branch\s+Coverage\s*[:=]\s*([\d.]+)\s*%/i);
    if (branchCov) coverage.branch = Number.parseFloat(branchCov[1]);
    const assertCov = line.match(/Assertion\s+Coverage\s*[:=]\s*([\d.]+)\s*%/i);
    if (assertCov) coverage.assertion = Number.parseFloat(assertCov[1]);
  }

  // Prefer official UVM Report Summary totals if present
  if (summaryCounts) {
    if (summaryCounts.info !== null) counts.info = summaryCounts.info;
    if (summaryCounts.warning !== null) counts.warning = summaryCounts.warning;
    if (summaryCounts.error !== null) counts.error = summaryCounts.error;
    if (summaryCounts.fatal !== null) counts.fatal = summaryCounts.fatal;
  }

  let score = 100;
  score -= counts.fatal * 40;
  score -= counts.error * 15;
  score -= counts.assertionsFailed * 15;
  score -=
    counts.mismatches > 0 ? Math.min(35, 15 + Math.ceil(Math.log2(counts.mismatches + 1)) * 5) : 0;
  score -= Math.min(15, counts.warning * 3);
  if (coverage.functional !== null && coverage.functional < 85) score -= 10;
  score = Math.max(0, Math.min(100, score));

  const hasHardFailure =
    counts.fatal > 0 || counts.error > 0 || counts.assertionsFailed > 0 || counts.mismatches > 0;
  const verdict = hasHardFailure
    ? "FAIL"
    : counts.warning > 0 || (coverage.functional !== null && coverage.functional < 90)
      ? "WARN"
      : "PASS";

  const recommendations = [];
  if (hasHardFailure) {
    recommendations.push(
      `Simulation failed with ${counts.fatal} UVM_FATAL, ${counts.error} UVM_ERROR, ${counts.assertionsFailed} assertion failure(s), and ${counts.mismatches} output mismatch(es).`,
    );
    if (firstFailureTimeNs !== null) {
      recommendations.push(
        `Run eda_waveform_trace centered at time ${firstFailureTimeNs}ns${
          suggestedSignals.size > 0 ? ` for signal(s) [${[...suggestedSignals].join(", ")}]` : ""
        }${vcdPath ? ` on ${vcdPath}` : ""} to backtrace driving RTL logic.`,
      );
    }
  } else if (verdict === "WARN") {
    recommendations.push(
      "Simulation passed without errors, but warnings or sub-90% coverage remain. Expand constrained-random sequences or review UVM_WARNING items.",
    );
  } else {
    recommendations.push("UVM simulation passed cleanly with zero errors/fatals.");
  }

  return {
    file,
    vcdPath,
    verdict,
    score,
    counts,
    coverage,
    firstFailureTimeNs,
    suggestedTraceSignals: [...suggestedSignals],
    findings,
    recommendations,
    analyzedAt: new Date().toISOString(),
  };
}

/**
 * Read a UVM/simulation log file from disk and analyze it.
 */
export async function analyzeUvmLogFile(logPath, options = {}) {
  const text = await readFile(logPath, "utf8");
  return analyzeUvmLog(text, { ...options, file: options.file || logPath });
}
