import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { MailCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";
import { SignIn } from "@/pages/my";

/** Sign up with a name and email. `email` is set when the person is signed in and only their name is missing. */
export function Register({ client, clientName, email: known, help }: { client?: string; clientName?: string; email?: string; help?: string }) {
  const { toast } = useToast();
  const [signIn, setSignIn] = useState(false);
  const [name, setName] = useState("");
  const [typed, setTyped] = useState("");
  const [sent, setSent] = useState(false);
  const email = known ?? typed;
  const send = useMutation({
    mutationFn: () => api<{ done?: boolean }>("POST", "/api/my/register", { name, email, ...(client ? { client } : {}) }),
    onSuccess: (r) => {
      if (r.done) queryClient.invalidateQueries({ queryKey: ["/api/my/session"] });
      else setSent(true);
    },
    onError: (e: Error) => toast({ title: "Could not register", description: e.message, variant: "destructive" }),
  });
  if (signIn)
    return (
      <div className="space-y-3">
        <SignIn returnTo="/submit" title="Sign in" blurb="Enter the email you registered with and we will send you a link." />
        <p className="text-center text-sm text-muted-foreground">New here? <button type="button" className="text-primary" onClick={() => setSignIn(false)} data-testid="button-to-register">Register</button></p>
      </div>
    );
  return (
    <div className="space-y-3">
      <div className="space-y-4 rounded-lg border bg-background p-5 sm:p-6" data-testid="register">
        <div>
          <h1 className="text-lg font-semibold">Register to send a request</h1>
          <p className="text-sm text-muted-foreground">You do this once{clientName ? `, for ${clientName}` : ""}. There is no password to remember.</p>
        </div>
        {sent ? (
          <div className="flex items-start gap-2 rounded-md border bg-muted/40 p-3 text-sm" data-testid="text-register-sent">
            <MailCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" />
            <p>Check your email. If {email} can be used here, we sent a link to it. Open the link within 15 minutes to finish.</p>
          </div>
        ) : (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
            <div className="space-y-1.5">
              <Label htmlFor="r-name">Your name</Label>
              <Input id="r-name" required minLength={2} maxLength={120} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} data-testid="input-register-name" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="r-email">Work email</Label>
              <Input id="r-email" type="email" required autoComplete="email" readOnly={!!known} value={email} onChange={(e) => setTyped(e.target.value)} data-testid="input-register-email" />
            </div>
            <Button type="submit" className="w-full" disabled={send.isPending} data-testid="button-register">{send.isPending ? "Sending..." : "Register"}</Button>
          </form>
        )}
        {help ? <p className="rounded-md border bg-muted/40 p-3 text-sm">{help}</p> : null}
      </div>
      {known ? null : <p className="text-center text-sm text-muted-foreground">Already registered? <button type="button" className="text-primary" onClick={() => setSignIn(true)} data-testid="button-to-signin">Sign in</button></p>}
    </div>
  );
}
