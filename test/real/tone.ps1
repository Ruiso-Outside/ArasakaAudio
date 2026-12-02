# Teste real: toca um tom numa saída escolhida, com trechos de alturas diferentes.
# Uso: tone.ps1 -Device "Saída Digital" -Pattern "30:4,3:6,30:8"   (dB abaixo do máximo:segundos, ...)
# -Also "<saída>": abre também uma sessão PARADA (só silêncio) em outra saída, como um app que tem sessão em duas saídas
param([string]$Device = "", [string]$Pattern = "20:5", [string]$Also = "")
$ErrorActionPreference = 'Stop'
Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class Tone {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
  struct WAVEOUTCAPS { public ushort wMid, wPid; public uint ver; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string name; public uint fmts; public ushort ch, res; public uint sup; }
  [StructLayout(LayoutKind.Sequential)] struct WAVEFORMATEX { public ushort tag, ch; public uint rate, bps; public ushort align, bits, size; }
  [StructLayout(LayoutKind.Sequential)] struct WAVEHDR { public IntPtr data; public uint len, rec; public IntPtr user; public uint flags, loops; public IntPtr next, res; }
  [DllImport("winmm.dll")] static extern int waveOutGetNumDevs();
  [DllImport("winmm.dll", CharSet = CharSet.Auto)] static extern int waveOutGetDevCaps(IntPtr id, ref WAVEOUTCAPS c, int size);
  [DllImport("winmm.dll")] static extern int waveOutOpen(out IntPtr h, IntPtr id, ref WAVEFORMATEX f, IntPtr cb, IntPtr inst, int flags);
  [DllImport("winmm.dll")] static extern int waveOutPrepareHeader(IntPtr h, IntPtr hdr, int size);
  [DllImport("winmm.dll")] static extern int waveOutWrite(IntPtr h, IntPtr hdr, int size);
  [DllImport("winmm.dll")] static extern int waveOutReset(IntPtr h);
  [DllImport("winmm.dll")] static extern int waveOutClose(IntPtr h);
  public static void Play(string dev, string pattern, string also) {
    int id = -1;
    for (int i = 0; i < waveOutGetNumDevs(); i++) {
      var c = new WAVEOUTCAPS(); waveOutGetDevCaps((IntPtr)i, ref c, Marshal.SizeOf(c));
      Console.WriteLine("device " + i + ": " + c.name);
      if (id < 0 && dev.Length > 0 && c.name.StartsWith(dev, StringComparison.OrdinalIgnoreCase)) id = i;
    }
    if (dev.Length > 0 && id < 0) throw new Exception("saída não encontrada: " + dev);
    IntPtr h2 = IntPtr.Zero;
    if (also.Length > 0) {
      int id2 = -1;
      for (int i = 0; i < waveOutGetNumDevs(); i++) { var c = new WAVEOUTCAPS(); waveOutGetDevCaps((IntPtr)i, ref c, Marshal.SizeOf(c)); if (c.name.StartsWith(also, StringComparison.OrdinalIgnoreCase)) { id2 = i; break; } }
      if (id2 < 0) throw new Exception("saída não encontrada: " + also);
      var f2 = new WAVEFORMATEX { tag = 1, ch = 2, rate = 44100, bits = 16, align = 4, bps = 44100 * 4 };
      waveOutOpen(out h2, (IntPtr)id2, ref f2, IntPtr.Zero, IntPtr.Zero, 0);
      var sil = new short[4410 * 2]; var gs = GCHandle.Alloc(sil, GCHandleType.Pinned);
      var hs = new WAVEHDR { data = gs.AddrOfPinnedObject(), len = (uint)(sil.Length * 2) };
      IntPtr ps = Marshal.AllocHGlobal(Marshal.SizeOf(hs)); Marshal.StructureToPtr(hs, ps, false);
      waveOutPrepareHeader(h2, ps, Marshal.SizeOf(hs)); waveOutWrite(h2, ps, Marshal.SizeOf(hs));
      Console.WriteLine("sessão parada também em " + id2);
    }
    const int rate = 44100;
    var parts = pattern.Split(',');
    int total = 0; foreach (var p in parts) total += (int)(double.Parse(p.Split(':')[1], System.Globalization.CultureInfo.InvariantCulture) * rate);
    var buf = new short[total * 2]; int n = 0;
    foreach (var p in parts) {
      var kv = p.Split(':');
      double amp = Math.Pow(10, -double.Parse(kv[0], System.Globalization.CultureInfo.InvariantCulture) / 20);
      int len = (int)(double.Parse(kv[1], System.Globalization.CultureInfo.InvariantCulture) * rate);
      for (int i = 0; i < len; i++, n++) { short v = (short)(amp * 32767 * Math.Sin(2 * Math.PI * 440 * n / rate)); buf[2 * n] = v; buf[2 * n + 1] = v; }
    }
    var f = new WAVEFORMATEX { tag = 1, ch = 2, rate = rate, bits = 16, align = 4, bps = rate * 4 };
    IntPtr h; int r = waveOutOpen(out h, (IntPtr)id, ref f, IntPtr.Zero, IntPtr.Zero, 0);
    if (r != 0) throw new Exception("waveOutOpen " + r);
    var gh = GCHandle.Alloc(buf, GCHandleType.Pinned);
    var hdr = new WAVEHDR { data = gh.AddrOfPinnedObject(), len = (uint)(buf.Length * 2) };
    IntPtr ph = Marshal.AllocHGlobal(Marshal.SizeOf(hdr)); Marshal.StructureToPtr(hdr, ph, false);
    waveOutPrepareHeader(h, ph, Marshal.SizeOf(hdr)); waveOutWrite(h, ph, Marshal.SizeOf(hdr));
    Console.WriteLine("tocando " + pattern + " em " + id);
    Thread.Sleep((int)(1000.0 * total / rate) + 300);
    waveOutReset(h); waveOutClose(h); gh.Free();
    if (h2 != IntPtr.Zero) { waveOutReset(h2); waveOutClose(h2); }
  }
}
'@
[Tone]::Play($Device, $Pattern, $Also)
