// ARASAKA AUDIO // modo fino: pega o som de UM app (captura por processo do Windows 10 2004+/11), passa por um limitador
// que age em milissegundos (só o instante do estouro é baixado) e toca de novo na mesma saída. O som original do app
// fica mudo enquanto isso. Atraso típico: 20 a 40 ms.
using System;
using System.Runtime.InteropServices;
using System.Threading;

namespace ArasakaAudio {
  [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioClient {
    [PreserveSig] int Initialize(int shareMode, uint flags, long bufferDuration, long periodicity, IntPtr format, IntPtr sessionGuid);
    [PreserveSig] int GetBufferSize(out uint frames);
    [PreserveSig] int GetStreamLatency(out long latency);
    [PreserveSig] int GetCurrentPadding(out uint padding);
    [PreserveSig] int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closest);
    [PreserveSig] int GetMixFormat(out IntPtr format);
    [PreserveSig] int GetDevicePeriod(out long dflt, out long min);
    [PreserveSig] int Start();
    [PreserveSig] int Stop();
    [PreserveSig] int Reset();
    [PreserveSig] int SetEventHandle(IntPtr handle);
    [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
  }
  [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioCaptureClient {
    [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devPos, out ulong qpcPos);
    [PreserveSig] int ReleaseBuffer(uint frames);
    [PreserveSig] int GetNextPacketSize(out uint frames);
  }
  [ComImport, Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioRenderClient {
    [PreserveSig] int GetBuffer(uint frames, out IntPtr data);
    [PreserveSig] int ReleaseBuffer(uint frames, uint flags);
  }
  [ComImport, Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionControl {
    [PreserveSig] int GetState(out int state);
    [PreserveSig] int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    [PreserveSig] int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string name, ref Guid ctx);
  }
  [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IActivateAudioInterfaceAsyncOperation {
    [PreserveSig] int GetActivateResult(out int hr, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
  }
  [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IActivateAudioInterfaceCompletionHandler {
    [PreserveSig] int ActivateCompleted(IActivateAudioInterfaceAsyncOperation op);
  }
  [ComImport, Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAgileObject { }

  [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
  public class ActivateHandler : IActivateAudioInterfaceCompletionHandler, IAgileObject {
    public readonly ManualResetEvent Done = new ManualResetEvent(false);
    public int Hr = -1; public object Result;
    public int ActivateCompleted(IActivateAudioInterfaceAsyncOperation op) {
      try { int hr; object o; op.GetActivateResult(out hr, out o); Hr = hr; Result = o; } catch (Exception e) { Hr = Marshal.GetHRForException(e); }
      Done.Set();
      return 0;
    }
  }

  [StructLayout(LayoutKind.Explicit, Size = 24)]
  struct BlobVariant { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public uint cb; [FieldOffset(16)] public IntPtr data; }

  public class FineStream {
    [DllImport("Mmdevapi.dll", ExactSpelling = true, PreserveSig = true)]
    static extern int ActivateAudioInterfaceAsync([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid iid, ref BlobVariant prms,
      IActivateAudioInterfaceCompletionHandler handler, out IActivateAudioInterfaceAsyncOperation op);

    const int RATE = 48000, CH = 2;
    const uint LOOPBACK = 0x20000, EVENTCB = 0x40000, AUTOCONV = 0x80000000, SRCQ = 0x08000000;
    static Guid IID_CLIENT = new Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2");
    static Guid IID_CAPTURE = new Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317");
    static Guid IID_RENDER = new Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2");
    static Guid IID_SVOL = new Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8");
    static Guid IID_SCTL = new Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD");
    // sessão própria no Mixer de Volume ("Arasaka Audio · modo fino"), separada do resto do PowerShell
    static Guid SESSION = new Guid("3F1B6C0E-58D2-4E07-9A3D-AA5A0D10F1E0");

    public readonly int Pid; public readonly string EndpointId;
    // ajustes (o motor muda a qualquer momento): teto em amplitude (0..1) e volume da pessoa (0..1)
    public volatile float Ceiling = 0.35f;
    public volatile float Gain = 1f;
    public volatile float ReleaseMs = 150f;
    // leitura para a tela: maior corte no último intervalo (dB, positivo), pico de entrada e saída, atraso
    public float StatCutDb, StatInPeak, StatOutPeak; public int LatencyMs; public long Packets, SilentPackets, Underruns; public string Error; public volatile bool Running;
    float accCut, accIn, accOut;
    readonly object statLock = new object();
    volatile bool stop;
    long muteUntil;   // até quando a cópia fica calada (troca do original pela cópia, sem pico no meio)
    public void MuteFor(int ms) { Interlocked.Exchange(ref muteUntil, DateTime.UtcNow.Ticks + ms * 10000L); }
    // troca do original pela cópia: a cópia fica calada até a captura mostrar que o original já abaixou
    // (o som que estava a caminho ainda vem alto e, compensado ×1000, viraria um pico). ratio = volume novo / antigo.
    volatile float swapRatio = 0;
    public void BeginSwap(float ratio) { swapRatio = Math.Max(1e-6f, ratio); }
    Thread thread;

    public FineStream(int pid, string endpointId) { Pid = pid; EndpointId = endpointId; }

    public void Start() {
      thread = new Thread(Loop) { IsBackground = true, Priority = ThreadPriority.Highest, Name = "fine-" + Pid };
      thread.SetApartmentState(ApartmentState.MTA);
      thread.Start();
    }
    public void Stop() { stop = true; if (thread != null) thread.Join(1500); }

    public void TakeStats(out float cutDb, out float inPk, out float outPk) {
      lock (statLock) { cutDb = accCut; inPk = accIn; outPk = accOut; accCut = 0; accIn = 0; accOut = 0; }
    }

    static IntPtr MakeFormat() {
      // IEEE float 32 bits, 48 kHz, estéreo
      IntPtr f = Marshal.AllocCoTaskMem(18);
      Marshal.WriteInt16(f, 0, 3); Marshal.WriteInt16(f, 2, CH); Marshal.WriteInt32(f, 4, RATE);
      Marshal.WriteInt32(f, 8, RATE * CH * 4); Marshal.WriteInt16(f, 12, CH * 4); Marshal.WriteInt16(f, 14, 32); Marshal.WriteInt16(f, 16, 0);
      return f;
    }

    IAudioClient ActivateLoopback() {
      IntPtr p = Marshal.AllocHGlobal(12);
      Marshal.WriteInt32(p, 0, 1);          // AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK
      Marshal.WriteInt32(p, 4, Pid);
      Marshal.WriteInt32(p, 8, 0);          // PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
      var v = new BlobVariant { vt = 65, cb = 12, data = p };
      var h = new ActivateHandler();
      IActivateAudioInterfaceAsyncOperation op;
      Guid iid = IID_CLIENT;
      int hr = ActivateAudioInterfaceAsync("VAD\\Process_Loopback", ref iid, ref v, h, out op);
      if (hr != 0) throw new Exception("captura do app indisponível (0x" + hr.ToString("x8") + "); precisa do Windows 10 2004 ou mais novo");
      if (!h.Done.WaitOne(5000)) throw new Exception("captura do app não respondeu");
      Marshal.FreeHGlobal(p);
      if (h.Hr != 0) throw new Exception("captura do app recusada (0x" + h.Hr.ToString("x8") + ")");
      return (IAudioClient)h.Result;
    }

    void Loop() {
      IAudioClient cap = null, ren = null;
      IntPtr fmt = MakeFormat();
      var capEv = new AutoResetEvent(false);
      try {
        cap = ActivateLoopback();
        Check(cap.Initialize(0, LOOPBACK | EVENTCB | AUTOCONV, 200000, 0, fmt, IntPtr.Zero), "iniciar captura");
        Check(cap.SetEventHandle(capEv.SafeWaitHandle.DangerousGetHandle()), "evento da captura");
        object o; Guid g = IID_CAPTURE; Check(cap.GetService(ref g, out o), "serviço de captura");
        var cc = (IAudioCaptureClient)o;

        // a saída é aberta nesta thread (MTA), com um enumerador próprio
        var en = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCo());
        IMMDevice device;
        Check(en.GetDevice(EndpointId, out device), "achar a saída");
        Guid gc = IID_CLIENT; object ro;
        Check(device.Activate(ref gc, 23, IntPtr.Zero, out ro), "abrir saída");
        ren = (IAudioClient)ro;
        IntPtr sg = Marshal.AllocCoTaskMem(16); Marshal.Copy(SESSION.ToByteArray(), 0, sg, 16);
        int ihr = ren.Initialize(0, AUTOCONV | SRCQ, 300000, 0, fmt, sg);
        Marshal.FreeCoTaskMem(sg);
        Check(ihr, "iniciar saída");
        // o Windows guarda volume/mudo por programa: a nossa sessão sempre começa em 100%, com som e com nome
        Guid ctx = Guid.Empty;
        try { Guid gv = IID_SVOL; object vo; if (ren.GetService(ref gv, out vo) == 0) { var sv = (ISimpleAudioVolume)vo; sv.SetMasterVolume(1f, ref ctx); sv.SetMute(false, ref ctx); } } catch { }
        try { Guid gs = IID_SCTL; object so; if (ren.GetService(ref gs, out so) == 0) ((IAudioSessionControl)so).SetDisplayName("Arasaka Audio · modo fino", ref ctx); } catch { }
        uint renSize; ren.GetBufferSize(out renSize);
        g = IID_RENDER; Check(ren.GetService(ref g, out o), "serviço de saída");
        var rc = (IAudioRenderClient)o;
        long lat; ren.GetStreamLatency(out lat);

        // limitador com olhar à frente de 3 ms: o ganho começa a descer antes do pico chegar (sem estalo)
        int look = RATE * 3 / 1000;
        var dl = new float[look * CH]; int di = 0;
        var tq = new float[look]; // ganho necessário de cada amostra na janela
        int ti = 0;
        float g1 = 1f;
        float cg = 0f;                       // ganho em uso, indo suave até Gain (~30 ms): sem "degraus" na subida
        float gk = (float)(1 - Math.Exp(-1.0 / (0.03 * RATE)));
        var fifo = new float[RATE * CH];   // 1 s
        var inBuf = new float[RATE * CH];  // pacote da captura
        var outBuf = new float[RATE * CH]; // pedaço para a saída
        int fr = 0, fw = 0, fn = 0;        // em amostras (já intercaladas)
        int target = RATE * CH * 10 / 1000; // segura ~10 ms na fila antes de começar a tocar
        bool primed = false;

        float recentPeak = 0f, swapThresh = 0f; bool swapping = false; long swapAt = 0; int lowPkts = 0;
        cap.Start();
        Running = true;
        int lastPad = 0;
        while (!stop) {
          capEv.WaitOne(50);
          uint pkt;
          while (cc.GetNextPacketSize(out pkt) == 0 && pkt > 0) {
            IntPtr data; uint frames, flags; ulong dp, qp;
            if (cc.GetBuffer(out data, out frames, out flags, out dp, out qp) != 0) break;
            bool silent = (flags & 2) != 0 || DateTime.UtcNow.Ticks < Interlocked.Read(ref muteUntil);
            Packets++; if (silent) SilentPackets++;
            if (frames > RATE) frames = RATE;
            if (!silent) Marshal.Copy(data, inBuf, 0, (int)frames * CH);
            float raw = 0f;
            if ((flags & 2) == 0) { if (silent) Marshal.Copy(data, inBuf, 0, (int)frames * CH); for (int i = 0; i < frames * CH; i++) { float x = Math.Abs(inBuf[i]); if (x > raw) raw = x; } }
            if (swapRatio > 0) { swapping = true; swapAt = DateTime.UtcNow.Ticks; swapThresh = recentPeak * swapRatio * 4f; swapRatio = 0; lowPkts = 0; }
            if (swapping) {
              double el = (DateTime.UtcNow.Ticks - swapAt) / 10000.0;
              // já chegou o som abaixado (dois pacotes seguidos), ou o app está quieto; mínimo 20 ms, máximo 250 ms
              lowPkts = raw <= swapThresh ? lowPkts + 1 : 0;
              if ((el >= 20 && lowPkts >= 2) || el > 250) { swapping = false; g1 = 1f; for (int k = 0; k < look; k++) tq[k] = 1f; }
              silent = true;   // este pacote ainda não sai
            }
            recentPeak = Math.Max(raw, recentPeak * 0.7f);
            float relCoef = (float)(1 - Math.Exp(-1.0 / (Math.Max(5f, ReleaseMs) / 1000.0 * RATE)));
            float ceil = Math.Max(0.001f, Ceiling), gain = Gain;
            if (cg == 0f) cg = gain;
            float mCut = 1f, mIn = 0f, mOut = 0f;
            for (uint i = 0; i < frames; i++) {
              float l = 0, r = 0;
              cg += (gain - cg) * gk;
              if (!silent) { l = inBuf[i * 2] * cg; r = inBuf[i * 2 + 1] * cg; }
              float a = Math.Max(Math.Abs(l), Math.Abs(r));
              if (a > mIn) mIn = a;
              tq[ti] = a > ceil ? ceil / a : 1f; ti = (ti + 1) % look;
              float need = 1f; for (int k = 0; k < look; k++) if (tq[k] < need) need = tq[k];
              if (need < g1) g1 = need; else g1 += (need - g1) * relCoef;
              // saída = amostra de 3 ms atrás × ganho
              float ol = dl[di] * g1, orr = dl[di + 1] * g1;
              dl[di] = l; dl[di + 1] = r; di = (di + 2) % dl.Length;
              if (ol > ceil) ol = ceil; else if (ol < -ceil) ol = -ceil;     // garantia
              if (orr > ceil) orr = ceil; else if (orr < -ceil) orr = -ceil;
              float ao = Math.Max(Math.Abs(ol), Math.Abs(orr)); if (ao > mOut) mOut = ao;
              if (g1 < mCut) mCut = g1;
              if (fn + 2 > fifo.Length) { fr = (fr + 2) % fifo.Length; fn -= 2; }   // fila cheia: joga fora o mais velho
              fifo[fw] = ol; fifo[(fw + 1) % fifo.Length] = orr; fw = (fw + 2) % fifo.Length; fn += 2;
            }
            cc.ReleaseBuffer(frames);
            lock (statLock) { float cdb = mCut < 1f ? (float)(-20 * Math.Log10(mCut)) : 0f; if (cdb > accCut) accCut = cdb; if (mIn > accIn) accIn = mIn; if (mOut > accOut) accOut = mOut; }
          }
          if (!primed) {
            if (fn < target) continue;
            // começa com 10 ms de silêncio na saída: folga para a captura chegar sem buracos
            IntPtr sb0; int pre = RATE / 100;
            if (rc.GetBuffer((uint)pre, out sb0) == 0) rc.ReleaseBuffer((uint)pre, 2);
            ren.Start(); primed = true;
          }
          // passa o que tem na fila para a saída
          uint pad; ren.GetCurrentPadding(out pad);
          if (pad == 0) Underruns++;             // a saída ficou sem som para tocar (estalo)
          int room = (int)(renSize - pad);
          // fila crescendo demais (relógios diferentes): descarta para não acumular atraso
          int maxQ = RATE * CH * 40 / 1000;
          if (fn > maxQ) { int drop = (fn - target) & ~1; fr = (fr + drop) % fifo.Length; fn -= drop; }
          int frames2 = Math.Min(room, fn / CH);
          if (frames2 > 0) {
            IntPtr buf;
            if (rc.GetBuffer((uint)frames2, out buf) == 0) {
              for (int i = 0; i < frames2 * CH; i++) { outBuf[i] = fifo[fr]; fr = (fr + 1) % fifo.Length; }
              Marshal.Copy(outBuf, 0, buf, frames2 * CH);
              fn -= frames2 * CH;
              rc.ReleaseBuffer((uint)frames2, 0);
            }
          }
          ren.GetCurrentPadding(out pad); lastPad = (int)pad;
          // atraso: o que espera na saída + o que espera na fila + o pacote da captura (10 ms) + o olhar à frente (3 ms)
          LatencyMs = (int)(lat / 10000) + (lastPad + fn / CH) * 1000 / RATE + 10 + 3;
        }
      } catch (Exception e) {
        Error = e.Message;
      } finally {
        Running = false;
        try { if (cap != null) cap.Stop(); } catch { }
        try { if (ren != null) ren.Stop(); } catch { }
        if (cap != null) Marshal.ReleaseComObject(cap);
        if (ren != null) Marshal.ReleaseComObject(ren);
        Marshal.FreeCoTaskMem(fmt);
      }
    }

    static void Check(int hr, string what) { if (hr != 0) throw new Exception(what + " (0x" + hr.ToString("x8") + ")"); }
  }
}
