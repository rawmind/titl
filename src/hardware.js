export const CPU_ARCH = Object.freeze({ X64: 'x64', ARM64: 'arm64', X86: 'x86', ARM: 'arm', OTHER: 'other' });
export const GPU_BACKEND = Object.freeze({ METAL: 'metal', CUDA: 'cuda', VULKAN: 'vulkan', OTHER: 'other', NONE: 'none' });
export const GPU_VENDOR = Object.freeze({ APPLE: 'apple', NVIDIA: 'nvidia', AMD: 'amd', INTEL: 'intel', OTHER: 'other', NONE: 'none' });
export const OTHER_MODEL = 'other';
export const DEVICE_MEMORY_MARK = 'b';
export const SHARED_MEMORY_MARK = 'u';
export const PLATFORM_HINTS = Object.freeze(['platformVersion']);
export const HELPER_HARDWARE_KEYS = Object.freeze(['ram_gb', 'cpu_arch', 'cpus', 'gpu_backend', 'gpu_vendor', 'vram_gb', 'vram_shared', 'arch', 'threads', 'backend']);

const THREADS_MAX = 4096;
const CPU_THREADS_SEPARATOR = '.';
const RAM_GB_MAX = 65_536;
const VRAM_GB_MAX = 65_536;
const CPU_BACKEND = 'CPU';

const ARCH_CODES = Object.freeze({
  x64: CPU_ARCH.X64,
  x86_64: CPU_ARCH.X64,
  'x86-64': CPU_ARCH.X64,
  amd64: CPU_ARCH.X64,
  arm64: CPU_ARCH.ARM64,
  aarch64: CPU_ARCH.ARM64,
  x86: CPU_ARCH.X86,
  'x86-32': CPU_ARCH.X86,
  i386: CPU_ARCH.X86,
  i686: CPU_ARCH.X86,
  arm: CPU_ARCH.ARM,
});

const GPU_NAMES = Object.freeze([
  [/^(?:MTL|Metal)/i, GPU_BACKEND.METAL],
  [/^CUDA/i, GPU_BACKEND.CUDA],
  [/^Vulkan/i, GPU_BACKEND.VULKAN],
]);

const MODEL_FILE = /^ggml-(tiny|base|small|medium|large-v[1-3]-turbo|large-v[1-3]|large)(\.en)?(-sr)?(?:[-.]|$)/;

const BACKENDS = new Set(Object.values(GPU_BACKEND));
const VENDORS = new Set(Object.values(GPU_VENDOR));
const CODES = new Set(Object.values(CPU_ARCH));

const wholeIn = (value, max) => (Number.isInteger(value) && value > 0 && value <= max ? value : null);

export function archCode(arch) {
  if (typeof arch !== 'string' || arch === '') return null;
  const lower = arch.toLowerCase();
  return ARCH_CODES[lower] ?? (CODES.has(lower) ? lower : CPU_ARCH.OTHER);
}

export function cpuParam(arch, threads) {
  const code = archCode(arch);
  if (code === null) return null;
  const count = wholeIn(threads, THREADS_MAX);
  return count === null ? code : `${code}${CPU_THREADS_SEPARATOR}${count}`;
}

export function cpuWithThreads(cpu, ...known) {
  if (typeof cpu !== 'string' || cpu.includes(CPU_THREADS_SEPARATOR)) return cpu;
  return known.find((other) => typeof other === 'string' && other.startsWith(`${cpu}${CPU_THREADS_SEPARATOR}`)) ?? cpu;
}

function loggedThreads(threads) {
  const total = String(threads ?? '').split('/')[1];
  return total === undefined ? null : Number.parseInt(total, 10);
}

export function backendKind(info) {
  if (BACKENDS.has(info?.gpu_backend)) return info.gpu_backend;
  const backend = typeof info?.backend === 'string' ? info.backend : '';
  if (backend === CPU_BACKEND) return GPU_BACKEND.NONE;
  const name = backend.match(/^GPU \((.+)\)$/)?.[1];
  if (name === undefined) return null;
  return GPU_NAMES.find(([pattern]) => pattern.test(name))?.[1] ?? GPU_BACKEND.OTHER;
}

function vendorCode(info, gpu) {
  if (VENDORS.has(info.gpu_vendor)) return info.gpu_vendor;
  return gpu === GPU_BACKEND.NONE ? GPU_VENDOR.NONE : null;
}

function vramParam(info, gpu) {
  if (gpu === GPU_BACKEND.NONE) return null;
  const gb = wholeIn(info.vram_gb, VRAM_GB_MAX);
  if (gb === null) return null;
  return info.vram_shared === true ? `${gb}${SHARED_MEMORY_MARK}` : String(gb);
}

export function helperHardware(info) {
  if (info === null || typeof info !== 'object') return {};
  const ram = wholeIn(info.ram_gb, RAM_GB_MAX);
  const gpu = backendKind(info);
  return {
    cpu: cpuParam(info.cpu_arch ?? info.arch, info.cpus ?? loggedThreads(info.threads)),
    ram: ram === null ? null : String(ram),
    gpu,
    gpuv: vendorCode(info, gpu),
    vram: vramParam(info, gpu),
  };
}

export function pickHelperHardware(info) {
  if (info === null || typeof info !== 'object') return null;
  return Object.fromEntries(HELPER_HARDWARE_KEYS.filter((key) => info[key] != null).map((key) => [key, info[key]]));
}

export function osMajor(platformVersion) {
  const major = String(platformVersion ?? '').match(/^(\d{1,4})(?:\.|$)/)?.[1];
  return major === undefined ? null : String(Number(major));
}

export function deviceMemoryParam(deviceMemory) {
  if (!Number.isFinite(deviceMemory) || deviceMemory <= 0 || deviceMemory > RAM_GB_MAX) return null;
  return `${deviceMemory}${DEVICE_MEMORY_MARK}`;
}

export function browserHardware({ arch, threads, deviceMemory, platformVersion } = {}) {
  return { cpu: cpuParam(arch, threads), ram: deviceMemoryParam(deviceMemory), osv: osMajor(platformVersion) };
}

export function modelName(path) {
  if (typeof path !== 'string' || path === '') return null;
  const file = path.split(/[\\/]/).at(-1);
  const match = file.match(MODEL_FILE);
  return match ? `${match[1]}${match[2] ?? ''}${match[3] ?? ''}` : OTHER_MODEL;
}

export const HELPER_FIELDS = Object.freeze(['cpu', 'ram', 'gpu', 'gpuv', 'vram']);

const BROWSER_MEMORY = new RegExp(`^\\d+(?:\\.\\d+)?${DEVICE_MEMORY_MARK}$`);

export const answeredHardware = (fields) => HELPER_FIELDS.some((key) => fields?.[key] != null);

export const browserMemory = (value) => (typeof value === 'string' && BROWSER_MEMORY.test(value) ? value : null);
