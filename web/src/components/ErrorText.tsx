export function ErrorText({ error }: { error: string }) {
  return error ? (
    <p className="notice my-3" role="alert">
      {error}
    </p>
  ) : null;
}
