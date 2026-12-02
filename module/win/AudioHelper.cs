// ARASAKA AUDIO // ponte com o som do Windows (Core Audio), compilada pelo próprio Windows (PowerShell Add-Type).
// Fala com o motor do módulo por linhas JSON:
//   saída  {"t":"snap",...}  a cada tique: saídas de áudio (volume, pico) e os apps tocando em cada uma (volume, pico)
//   entrada {"c":"svol","ep":"<id da saída>","id":"<id da sessão>","v":0.42}   volume de um app (0..1)
//           {"c":"epdb","ep":"<id>","db":-12.5}                                volume da saída em dB
//           {"c":"smute","ep":"<id>","id":"<sessão>","m":true}                 deixa um app mudo (modo fino)
//           {"c":"fine","ep":"<id>","pid":123,"ceil":0.3,"gain":0.8,"rel":150}  liga/ajusta o modo fino de um processo
//           {"c":"unfine","pid":123}                                           desliga o modo fino
//           {"c":"rate","ms":50}  intervalo entre tiques     {"c":"quit"}  encerra
// Só lê e muda volumes, sem privilégio de administrador.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace ArasakaAudio {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCo { }

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
    [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
  }

  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceCollection {
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int Item(int index, out IMMDevice device);
  }

  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore store);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetState(out int state);
  }

  [StructLayout(LayoutKind.Sequential)] struct PropertyKey { public Guid fmtid; public int pid; }
  [StructLayout(LayoutKind.Sequential)] struct PropVariant { public ushort vt; public ushort r1, r2, r3; public IntPtr p; public IntPtr p2; }

  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int GetAt(int index, out PropertyKey key);
    [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
  }

  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    [PreserveSig] int RegisterControlChangeNotify(IntPtr notify);
    [PreserveSig] int UnregisterControlChangeNotify(IntPtr notify);
    [PreserveSig] int GetChannelCount(out int count);
    [PreserveSig] int SetMasterVolumeLevel(float db, ref Guid ctx);
    [PreserveSig] int SetMasterVolumeLevelScalar(float level, ref Guid ctx);
    [PreserveSig] int GetMasterVolumeLevel(out float db);
    [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
    [PreserveSig] int SetChannelVolumeLevel(int ch, float db, ref Guid ctx);
    [PreserveSig] int SetChannelVolumeLevelScalar(int ch, float level, ref Guid ctx);
    [PreserveSig] int GetChannelVolumeLevel(int ch, out float db);
    [PreserveSig] int GetChannelVolumeLevelScalar(int ch, out float level);
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
    [PreserveSig] int GetVolumeStepInfo(out int step, out int count);
    [PreserveSig] int VolumeStepUp(ref Guid ctx);
    [PreserveSig] int VolumeStepDown(ref Guid ctx);
    [PreserveSig] int QueryHardwareSupport(out int mask);
    [PreserveSig] int GetVolumeRange(out float min, out float max, out float inc);
  }

  [ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioMeterInformation {
    [PreserveSig] int GetPeakValue(out float peak);
  }

  [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionManager2 {
    [PreserveSig] int GetAudioSessionControl(IntPtr guid, int flags, out IntPtr ctl);
    [PreserveSig] int GetSimpleAudioVolume(IntPtr guid, int flags, out IntPtr vol);
    [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator e);
  }

  [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionEnumerator {
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int GetSession(int index, out IAudioSessionControl2 session);
  }

  [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionControl2 {
    [PreserveSig] int GetState(out int state);
    [PreserveSig] int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    [PreserveSig] int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string name, ref Guid ctx);
    [PreserveSig] int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string path);
    [PreserveSig] int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid ctx);
    [PreserveSig] int GetGroupingParam(out Guid g);
    [PreserveSig] int SetGroupingParam(ref Guid g, ref Guid ctx);
    [PreserveSig] int RegisterAudioSessionNotification(IntPtr n);
    [PreserveSig] int UnregisterAudioSessionNotification(IntPtr n);
    [PreserveSig] int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetProcessId(out int pid);
    [PreserveSig] int IsSystemSoundsSession();
  }

  [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ISimpleAudioVolume {
    [PreserveSig] int SetMasterVolume(float level, ref Guid ctx);
    [PreserveSig] int GetMasterVolume(out float level);
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  }

  class Session {
    public string Id; public int Pid; public string Exe; public string Name; public bool Sys;
    public IAudioSessionControl2 Ctl; public ISimpleAudioVolume Vol; public IAudioMeterInformation Meter;
    public int State; public bool Self;
  }

  class Endpoint {
    public string Id; public string Name; public IMMDevice Dev;
    public IAudioEndpointVolume Vol; public IAudioMeterInformation Meter; public IAudioSessionManager2 Mgr;
    public float Min, Max;
    public Dictionary<string, Session> Sessions = new Dictionary<string, Session>();
  }

  public static class Helper {
    // contexto de evento próprio: as mudanças feitas pelo Arasaka Audio são reconhecíveis
    static Guid Ctx = new Guid("6A7C1D52-3E1B-4C8F-9B0E-A1A5A4A0D10F");
    static Guid IID_EPVOL = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
    static Guid IID_METER = new Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064");
    static Guid IID_MGR2 = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");
    static PropertyKey PKEY_FriendlyName = new PropertyKey { fmtid = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"), pid = 14 };
    const int CLSCTX_ALL = 23;

    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant pv);

    static IMMDeviceEnumerator Enumerator;
    static Dictionary<string, Endpoint> Eps = new Dictionary<string, Endpoint>();
    static string DefaultId = "";
    static Dictionary<int, string[]> ProcCache = new Dictionary<int, string[]>();
    static ConcurrentQueue<string> Inbox = new ConcurrentQueue<string>();
    static volatile bool Quit;
    static int Rate = 50;
    static Dictionary<int, FineStream> Fines = new Dictionary<int, FineStream>();
    static int MyPid = Process.GetCurrentProcess().Id;

    public static void Run(int rateMs) {
      Rate = Math.Max(20, Math.Min(1000, rateMs));
      try { Console.OutputEncoding = new UTF8Encoding(false); } catch { }
      Enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCo());
      var reader = new Thread(ReadInput) { IsBackground = true };
      reader.Start();
      long tick = 0;
      var sw = Stopwatch.StartNew();
      while (!Quit) {
        long t0 = sw.ElapsedMilliseconds;
        try {
          if (tick % 40 == 0) RefreshEndpoints();        // aparelhos novos ou removidos (~2 s)
          if (tick % 10 == 0) RefreshSessions();         // apps que começaram ou pararam de tocar (~0,5 s)
          string cmd;
          while (Inbox.TryDequeue(out cmd)) Handle(cmd);
          Console.Out.Write(Snapshot());
          Console.Out.Write('\n');
          Console.Out.Flush();
        } catch (Exception e) {
          Console.Out.Write("{\"t\":\"err\",\"msg\":" + Q(e.Message) + "}\n");
          Console.Out.Flush();
          if (tick % 40 != 0) tick = 39;                 // refaz tudo no próximo tique
        }
        tick++;
        int wait = Rate - (int)(sw.ElapsedMilliseconds - t0);
        if (wait > 0) Thread.Sleep(wait);
      }
      foreach (var f in Fines.Values) f.Stop();
    }

    static void ReadInput() {
      try {
        string line;
        while ((line = Console.In.ReadLine()) != null) Inbox.Enqueue(line);
      } catch { }
      Quit = true;  // o motor fechou: sai junto
    }

    // ------------------------------------------------------------------ comandos
    static void Handle(string line) {
      string c = Str(line, "c");
      if (c == "quit") { Quit = true; return; }
      if (c == "rate") { Rate = Math.Max(20, Math.Min(1000, (int)Num(line, "ms", 50))); return; }
      if (c == "unfine") {
        FineStream f; int pid = (int)Num(line, "pid", 0);
        if (Fines.TryGetValue(pid, out f)) { f.MuteFor(1000); f.Stop(); Fines.Remove(pid); }
        return;
      }
      if (c == "fine") {
        // {"c":"fine","ep":..,"pid":..,"ceil":..,"gain":..,"rel":..[,"sid":"<sessão>","hold":0.001]}
        int pid = (int)Num(line, "pid", 0); string epId = Str(line, "ep") ?? "";
        if (pid <= 0 || pid == MyPid) return;
        foreach (var e in Eps.Values) foreach (var x in e.Sessions.Values) if (x.Pid == pid && x.Id.IndexOf(COPY_GUID, StringComparison.OrdinalIgnoreCase) >= 0) return;   // outro leitor do Arasaka Audio
        FineStream f;
        if (Fines.TryGetValue(pid, out f) && (f.EndpointId != epId || (!f.Running && f.Error != null))) { f.Stop(); Fines.Remove(pid); f = null; }
        if (f == null) { f = new FineStream(pid, epId); Fines[pid] = f; f.Start(); }
        f.Ceiling = (float)Math.Max(0.001, Math.Min(1, Num(line, "ceil", 0.5)));
        float gain = (float)Math.Max(0, Math.Min(20000, Num(line, "gain", 1)));   // compensa o app original quase sem volume (×1000) e a subida (até +24 dB)
        // "hold": troca o original pela cópia de uma vez: a cópia fica calada até o som abaixado chegar na captura
        // (o que já estava a caminho ainda vem alto), abaixa o original e liga a compensação juntos
        string sid = Str(line, "sid"); double hold = Num(line, "hold", -1);
        Endpoint fep; Session fs;
        if (sid != null && hold >= 0 && f.Running && Eps.TryGetValue(epId, out fep) && fep.Sessions.TryGetValue(sid, out fs)) {
          float oldVol; fs.Vol.GetMasterVolume(out oldVol);
          f.BeginSwap(oldVol > 0 ? (float)hold / oldVol : 1f);
          fs.Vol.SetMasterVolume((float)hold, ref Ctx);
        }
        f.Gain = gain;
        f.ReleaseMs = (float)Math.Max(5, Math.Min(2000, Num(line, "rel", 150)));
        return;
      }
      Endpoint ep;
      if (!Eps.TryGetValue(Str(line, "ep") ?? "", out ep)) return;
      if (c == "svol") {
        Session s;
        if (!ep.Sessions.TryGetValue(Str(line, "id") ?? "", out s)) return;
        float v = (float)Math.Max(0, Math.Min(1, Num(line, "v", -1)));
        if (Num(line, "v", -1) < 0) return;
        s.Vol.SetMasterVolume(v, ref Ctx);
      } else if (c == "smute") {
        Session s;
        if (!ep.Sessions.TryGetValue(Str(line, "id") ?? "", out s)) return;
        s.Vol.SetMute(line.Contains("\"m\":true"), ref Ctx);
      } else if (c == "epdb") {
        float db = (float)Math.Max(ep.Min, Math.Min(ep.Max, Num(line, "db", ep.Max)));
        ep.Vol.SetMasterVolumeLevel(db, ref Ctx);
      }
    }

    // ------------------------------------------------------------------ aparelhos e sessões
    static void RefreshEndpoints() {
      IMMDevice def;
      DefaultId = "";
      if (Enumerator.GetDefaultAudioEndpoint(0, 1, out def) == 0 && def != null) { string id; def.GetId(out id); DefaultId = id ?? ""; }
      IMMDeviceCollection col;
      if (Enumerator.EnumAudioEndpoints(0, 1, out col) != 0) return;   // saídas (render), só as ativas
      int n; col.GetCount(out n);
      var seen = new HashSet<string>();
      for (int i = 0; i < n; i++) {
        IMMDevice d;
        if (col.Item(i, out d) != 0) continue;
        string id; d.GetId(out id);
        seen.Add(id);
        if (Eps.ContainsKey(id)) continue;
        var ep = new Endpoint { Id = id, Dev = d, Name = FriendlyName(d) };
        object o;
        Guid g = IID_EPVOL; if (d.Activate(ref g, CLSCTX_ALL, IntPtr.Zero, out o) == 0) ep.Vol = (IAudioEndpointVolume)o;
        g = IID_METER; if (d.Activate(ref g, CLSCTX_ALL, IntPtr.Zero, out o) == 0) ep.Meter = (IAudioMeterInformation)o;
        g = IID_MGR2; if (d.Activate(ref g, CLSCTX_ALL, IntPtr.Zero, out o) == 0) ep.Mgr = (IAudioSessionManager2)o;
        if (ep.Vol == null || ep.Meter == null || ep.Mgr == null) continue;
        float inc; ep.Vol.GetVolumeRange(out ep.Min, out ep.Max, out inc);
        Eps[id] = ep;
      }
      foreach (var id in new List<string>(Eps.Keys)) if (!seen.Contains(id)) Eps.Remove(id);
    }

    static void RefreshSessions() {
      foreach (var ep in Eps.Values) {
        IAudioSessionEnumerator en;
        if (ep.Mgr.GetSessionEnumerator(out en) != 0) continue;
        int n; en.GetCount(out n);
        var seen = new HashSet<string>();
        for (int i = 0; i < n; i++) {
          IAudioSessionControl2 ctl;
          if (en.GetSession(i, out ctl) != 0 || ctl == null) continue;
          string id; ctl.GetSessionInstanceIdentifier(out id);
          if (id == null) continue;
          int state; ctl.GetState(out state);
          if (state == 2) continue;                  // expirada
          seen.Add(id);
          Session s;
          if (!ep.Sessions.TryGetValue(id, out s)) {
            s = new Session { Id = id, Ctl = ctl, Vol = (ISimpleAudioVolume)ctl, Meter = (IAudioMeterInformation)ctl };
            ctl.GetProcessId(out s.Pid);
            s.Sys = ctl.IsSystemSoundsSession() == 0;
            s.Self = s.Pid == MyPid;
            string[] pi = ProcInfo(s.Pid);
            string dn; ctl.GetDisplayName(out dn);
            s.Exe = s.Sys ? "#system" : pi[0];
            s.Name = s.Sys ? "Sons do sistema" : (!string.IsNullOrEmpty(dn) && !dn.StartsWith("@") ? dn : pi[1]);
            ep.Sessions[id] = s;
          }
          s.State = state;
        }
        foreach (var id in new List<string>(ep.Sessions.Keys)) if (!seen.Contains(id)) ep.Sessions.Remove(id);
      }
    }

    static string[] ProcInfo(int pid) {
      string[] r;
      if (ProcCache.TryGetValue(pid, out r)) return r;
      string exe = "pid" + pid, name = exe;
      try {
        var p = Process.GetProcessById(pid);
        exe = p.ProcessName.ToLowerInvariant(); name = p.ProcessName;
        try {
          string desc = p.MainModule.FileVersionInfo.FileDescription;
          if (!string.IsNullOrEmpty(desc)) name = desc.Trim();
        } catch { }            // processo de outro usuário ou elevado: fica o nome do executável
      } catch { }
      r = new[] { exe, name };
      if (ProcCache.Count > 500) ProcCache.Clear();
      ProcCache[pid] = r;
      return r;
    }

    static string FriendlyName(IMMDevice d) {
      IPropertyStore ps;
      if (d.OpenPropertyStore(0, out ps) != 0) return "Saída de áudio";
      PropVariant pv;
      var k = PKEY_FriendlyName;
      if (ps.GetValue(ref k, out pv) != 0) return "Saída de áudio";
      string s = pv.vt == 31 ? Marshal.PtrToStringUni(pv.p) : null;
      PropVariantClear(ref pv);
      return string.IsNullOrEmpty(s) ? "Saída de áudio" : s;
    }

    // ------------------------------------------------------------------ foto do momento
    // a cópia do modo fino tem uma sessão com este GUID; o processo que a toca é um leitor do Arasaka Audio (este ou
    // outro rodando no PC) e nunca pode ser tratado como app: todas as sessões dele saem marcadas como "self"
    const string COPY_GUID = "3F1B6C0E-58D2-4E07-9A3D-AA5A0D10F1E0";

    static string Snapshot() {
      var sb = new StringBuilder(1024);
      var ours = new HashSet<int> { MyPid };
      foreach (var e in Eps.Values) foreach (var x in e.Sessions.Values) if (x.Id.IndexOf(COPY_GUID, StringComparison.OrdinalIgnoreCase) >= 0) ours.Add(x.Pid);
      sb.Append("{\"t\":\"snap\",\"eps\":[");
      bool first = true;
      foreach (var ep in Eps.Values) {
        float pk, scalar, db; bool mute;
        ep.Meter.GetPeakValue(out pk); ep.Vol.GetMasterVolumeLevelScalar(out scalar); ep.Vol.GetMasterVolumeLevel(out db); ep.Vol.GetMute(out mute);
        if (!first) sb.Append(','); first = false;
        sb.Append("{\"id\":").Append(Q(ep.Id)).Append(",\"name\":").Append(Q(ep.Name)).Append(",\"def\":").Append(ep.Id == DefaultId ? "true" : "false")
          .Append(",\"vol\":").Append(F(scalar)).Append(",\"db\":").Append(F(db)).Append(",\"min\":").Append(F(ep.Min)).Append(",\"max\":").Append(F(ep.Max))
          .Append(",\"mute\":").Append(mute ? "true" : "false").Append(",\"peak\":").Append(F(pk)).Append(",\"s\":[");
        bool f2 = true;
        foreach (var s in ep.Sessions.Values) {
          float sp = 0, sv = 0; bool sm = false;
          try { s.Meter.GetPeakValue(out sp); s.Vol.GetMasterVolume(out sv); s.Vol.GetMute(out sm); } catch { continue; }
          if (!f2) sb.Append(','); f2 = false;
          sb.Append("{\"id\":").Append(Q(s.Id)).Append(",\"pid\":").Append(s.Pid).Append(",\"exe\":").Append(Q(s.Exe)).Append(",\"name\":").Append(Q(s.Name))
            .Append(",\"vol\":").Append(F(sv)).Append(",\"mute\":").Append(sm ? "true" : "false").Append(",\"peak\":").Append(F(sp))
            .Append(",\"on\":").Append(s.State == 1 ? "true" : "false").Append(s.Self || ours.Contains(s.Pid) ? ",\"self\":true" : "").Append('}');
        }
        sb.Append("]}");
      }
      sb.Append("],\"fine\":[");
      first = true;
      foreach (var f in Fines.Values) {
        float cut, inPk, outPk; f.TakeStats(out cut, out inPk, out outPk);
        if (!first) sb.Append(','); first = false;
        sb.Append("{\"pid\":").Append(f.Pid).Append(",\"ep\":").Append(Q(f.EndpointId)).Append(",\"run\":").Append(f.Running ? "true" : "false")
          .Append(",\"cut\":").Append(F(cut)).Append(",\"in\":").Append(F(inPk)).Append(",\"out\":").Append(F(outPk)).Append(",\"lat\":").Append(f.LatencyMs).Append(",\"pk\":").Append(f.Packets).Append(",\"sil\":").Append(f.SilentPackets).Append(",\"und\":").Append(f.Underruns);
        if (f.Error != null) sb.Append(",\"err\":").Append(Q(f.Error));
        sb.Append('}');
      }
      sb.Append("]}");
      return sb.ToString();
    }

    static string F(float v) { return float.IsNaN(v) || float.IsInfinity(v) ? "0" : Math.Round(v, 5).ToString(CultureInfo.InvariantCulture); }
    static string Q(string s) {
      var sb = new StringBuilder("\"");
      foreach (char ch in s ?? "") {
        if (ch == '"' || ch == '\\') sb.Append('\\').Append(ch);
        else if (ch < 0x20) sb.Append("\\u").Append(((int)ch).ToString("x4"));
        else sb.Append(ch);
      }
      return sb.Append('"').ToString();
    }

    // leitura mínima das linhas de comando (objetos planos, chaves conhecidas)
    static string Str(string json, string key) {
      int i = json.IndexOf("\"" + key + "\"", StringComparison.Ordinal);
      if (i < 0) return null;
      i = json.IndexOf(':', i); if (i < 0) return null;
      i = json.IndexOf('"', i); if (i < 0) return null;
      var sb = new StringBuilder();
      for (int j = i + 1; j < json.Length; j++) {
        char ch = json[j];
        if (ch == '\\' && j + 1 < json.Length) {
          char nx = json[++j];
          if (nx == 'u' && j + 4 < json.Length) { sb.Append((char)Convert.ToInt32(json.Substring(j + 1, 4), 16)); j += 4; }
          else sb.Append(nx == 'n' ? '\n' : nx == 't' ? '\t' : nx);
        } else if (ch == '"') return sb.ToString();
        else sb.Append(ch);
      }
      return null;
    }
    static double Num(string json, string key, double dflt) {
      int i = json.IndexOf("\"" + key + "\"", StringComparison.Ordinal);
      if (i < 0) return dflt;
      i = json.IndexOf(':', i) + 1;
      int j = i;
      while (j < json.Length && " -+.0123456789eE".IndexOf(json[j]) >= 0) j++;
      double v;
      return double.TryParse(json.Substring(i, j - i).Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out v) ? v : dflt;
    }
  }
}
