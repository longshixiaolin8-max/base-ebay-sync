/** The same rule as signing up and the reset (services/lambdas/signup): Supabase itself may allow less. */
export const PASSWORD_RULE = "12文字以上で、大文字・小文字・数字・記号を組み合わせてください。";

export const isStrongPassword = (password: string): boolean =>
  password.length >= 12 && password.length <= 128 && /[A-Z]/.test(password) && /[a-z]/.test(password) && /[0-9]/.test(password) && /[^A-Za-z0-9]/.test(password);
