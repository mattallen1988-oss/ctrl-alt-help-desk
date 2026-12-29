import { useRef } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient, rawFetch } from "@/lib/queryClient";
import { LogoMark } from "@/components/app-shell";

async function loadImage(file: File) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    // An SVG without a set size reports 0
    return { img, w: img.naturalWidth || 512, h: img.naturalHeight || 512 };
  } catch {
    throw new Error("That file could not be read as a picture. Use a PNG, JPG, WebP, GIF or SVG file.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Draws the picture, whole and centered, on a transparent canvas and returns it as PNG. */
function toPng({ img, w, h }: { img: HTMLImageElement; w: number; h: number }, width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  const scale = Math.min(width / w, height / h);
  ctx.drawImage(img, (width - w * scale) / 2, (height - h * scale) / 2, w * scale, h * scale);
  return new Promise<Blob>((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error("The picture could not be converted"))), "image/png"));
}

export function LogoSettings() {
  const { toast } = useToast();
  const input = useRef<HTMLInputElement>(null);
  const { data: cfg } = useQuery<{ logoUrl?: string | null }>({ queryKey: ["/api/public/config"] });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["/api/public/config"] });

  const upload = useMutation({
    mutationFn: async (file: File) => {
      const pic = await loadImage(file);
      // Shown about 28 pixels tall, so this stays sharp on any screen
      const scale = Math.min(800 / pic.w, 256 / pic.h);
      const logo = await toPng(pic, Math.max(1, Math.round(pic.w * scale)), Math.max(1, Math.round(pic.h * scale)));
      const icon = await toPng(pic, 512, 512);
      const put = (kind: string, body: Blob) => rawFetch(`/api/settings/branding/${kind}`, { method: "PUT", headers: { "Content-Type": "image/png" }, body });
      await put("logo", logo);
      await put("icon", icon);
    },
    onSuccess: () => toast({ title: "Logo saved" }),
    onError: (e: Error) => toast({ title: "Could not save the logo", description: e.message, variant: "destructive" }),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: () => api("DELETE", "/api/settings/branding"),
    onSuccess: () => toast({ title: "Built-in logo restored" }),
    onError: (e: Error) => toast({ title: "Could not remove the logo", description: e.message, variant: "destructive" }),
    onSettled: refresh,
  });
  const busy = upload.isPending || remove.isPending;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2" data-testid="logo-preview">
        <div className="flex h-14 items-center rounded-md border bg-white px-4"><LogoMark url={cfg?.logoUrl} /></div>
        <div className="flex h-14 items-center rounded-md border bg-slate-950 px-4"><LogoMark url={cfg?.logoUrl} /></div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
          className="hidden"
          data-testid="input-logo-file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) upload.mutate(f);
          }}
        />
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()} data-testid="button-upload-logo">
          <Upload /> {upload.isPending ? "Uploading..." : "Upload logo"}
        </Button>
        {cfg?.logoUrl ? (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => remove.mutate()} data-testid="button-remove-logo">
            Use built-in logo
          </Button>
        ) : null}
      </div>
    </div>
  );
}
