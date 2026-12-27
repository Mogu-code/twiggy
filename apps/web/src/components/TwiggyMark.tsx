export function TwiggyMark({ size = 20 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M5 13.5C5 18.7467 9.02944 23 14 23C18.9706 23 23 18.7467 23 13.5H5Z"
        fill="currentColor"
      />
      <path
        d="M9.5 10.5C9.5 7.5 12.2 6.8 13.4 4.5"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <path
        d="M15.6 10.5C15.6 7.8 17.8 7.2 18.7 5.2"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </svg>
  );
}
