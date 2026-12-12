import { execFile, spawn } from 'node:child_process';
import { cpus, freemem, platform, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const run = promisify(execFile);
const sampleIntervalMs = 1000;
const mib = value => Math.round(value / 1048576);
const round = value => Math.round(value * 10) / 10;

export function benchmarkHardware() {
  const processors = cpus();
  return { platform:platform(),cpu:processors[0]?.model.trim(),logicalCores:processors.length,ramMiB:mib(totalmem()) };
}

function ollamaProcesses(onSample) {
  if (platform() !== 'win32') return null;
  const powershell = `$samplingClock = [Diagnostics.Stopwatch]::StartNew()
  while ($true) {
    $processes = @(Get-Process -Name ollama -ErrorAction SilentlyContinue | ForEach-Object {
      @{ pid = $_.Id; cpuSeconds = $_.CPU; workingSet = $_.WorkingSet64 }
    })
    ConvertTo-Json -InputObject @{ elapsed = $samplingClock.Elapsed.TotalMilliseconds; processes = $processes } -Compress
    Start-Sleep -Milliseconds ${sampleIntervalMs}
  }`;
  const sampler = spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',powershell],{
    windowsHide:true,stdio:['ignore','pipe','ignore'],
  });
  sampler.on('error',() => {});
  const lines = createInterface({input:sampler.stdout});
  lines.on('line',line => {
    try {
      const { elapsed,processes } = JSON.parse(line);
      if (Number.isFinite(elapsed) && Array.isArray(processes)) onSample(elapsed,processes);
    } catch {
      // Sampling continues after a malformed line.
    }
  });
  return () => {
    lines.close();
    sampler.kill();
  };
}

export function sampleBenchmarkResources() {
  const logicalCores = Math.max(1,cpus().length);
  const initialNodeCpu = process.cpuUsage();
  const start = performance.now();
  let peakNodeRss = 0;
  let peakHostUsedRam = 0;
  let ollamaSamples = 0;
  let peakOllamaWorkingSet = 0;
  let maxOllamaCpu = 0;
  let ollamaCpuSeconds = 0;
  let last;
  let gpuSamples = 0;
  let gpuAvailable = true;
  let gpuPending;
  const gpuPeaks = [];

  function sampleGpu() {
    if (!gpuAvailable || gpuPending) return;
    gpuPending = run('nvidia-smi',['--query-gpu=name,memory.used,memory.total,utilization.gpu','--format=csv,noheader,nounits'],{
      windowsHide:true,timeout:900,maxBuffer:8192,
    }).then(({stdout}) => {
      const devices = stdout.trim().split(/\r?\n/).map(line => line.split(',').map(value => value.trim()));
      if (!devices.some(([,used,total]) => /^\d+$/.test(used) && /^\d+$/.test(total))) return;
      gpuSamples++;
      devices.forEach(([name,used,total,utilization],index) => {
        if (!/^\d+$/.test(used) || !/^\d+$/.test(total)) return;
        const previous = gpuPeaks[index];
        gpuPeaks[index] = {name,capacityMiB:Number(total),peakUsedMiB:Math.max(previous?.peakUsedMiB ?? 0,Number(used)),
          peakUtilizationPct:/^\d+$/.test(utilization) ? Math.max(previous?.peakUtilizationPct ?? 0,Number(utilization)) : previous?.peakUtilizationPct ?? null};
      });
    }).catch(error => {
      if (error.code === 'ENOENT') gpuAvailable = false;
    }).finally(() => {gpuPending = undefined;});
  }

  function sampleHost() {
    peakNodeRss = Math.max(peakNodeRss,process.memoryUsage().rss);
    peakHostUsedRam = Math.max(peakHostUsedRam,totalmem()-freemem());
    sampleGpu();
  }

  const stopOllama = ollamaProcesses((now,rows) => {
    if (rows.length) {
      ollamaSamples++;
      peakOllamaWorkingSet = Math.max(peakOllamaWorkingSet,rows.reduce((sum,row) => sum + (row.workingSet || 0),0));
    }
    const cpu = new Map(rows.filter(row => Number.isFinite(row.cpuSeconds)).map(row => [row.pid,row.cpuSeconds]));
    if (last && now > last.now) {
      const difference = [...cpu].reduce((sum,[pid,value]) => sum + Math.max(0,value-(last.cpu.get(pid) ?? 0)),0);
      ollamaCpuSeconds += difference;
      maxOllamaCpu = Math.max(maxOllamaCpu,difference * 100_000 / ((now-last.now)*logicalCores));
    }
    last = { now,cpu };
  });
  sampleHost();
  const timer = setInterval(sampleHost,sampleIntervalMs).unref();

  return async () => {
    clearInterval(timer);
    stopOllama?.();
    await gpuPending;
    const elapsedMs = performance.now() - start;
    const node = process.cpuUsage(initialNodeCpu);
    const nodeCpuMs = (node.user+node.system)/1000;
    return {
      sampleIntervalMs,spanMs:Math.round(elapsedMs),peakHostUsedRamMiB:mib(peakHostUsedRam),
      benchmarkNode:{cpuMs:Math.round(nodeCpuMs),peakRssMiB:mib(peakNodeRss)},
      ollamaProcesses:{samples:ollamaSamples,cpuMs:ollamaSamples > 1 ? Math.round(ollamaCpuSeconds*1000) : null,
        peakHostCpuPct:ollamaSamples > 1 ? round(maxOllamaCpu) : null,
        peakCombinedWorkingSetMiB:ollamaSamples ? mib(peakOllamaWorkingSet) : null},
      nvidia:{samples:gpuSamples,devices:gpuPeaks.filter(Boolean)},
    };
  };
}
