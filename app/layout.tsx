import "./styles.css";

export const metadata = { title: "Pipes", description: "Plans in, approved work out." };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
