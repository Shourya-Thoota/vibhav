import "./brand-logos.css";

// Logo files in public/brand/logos, saved on 2026-12-26 from each owner's own site and served as they came:
//   android-head.svg      developer.android.com/static/images/brand/android-head_flat.svg
//   google-g.png          developers.google.com/identity/images/g-logo.png
//   microsoft.svg         learn.microsoft.com, "Add Sign in with Microsoft" branding page
//   github-{black,white}  brand.github.com/GitHub_Logos.zip
//   discord.svg           discord.com/branding
// Replace a file with a newer one from the same place; never edit, recolour or redraw one.
export function BrandLogo({ file, width, height, className = "" }: { file: string; width: number; height: number; className?: string }) {
  return <img className={`brand-logo ${className}`.trim()} src={`/brand/logos/${file}`} width={width} height={height} alt="" />;
}
