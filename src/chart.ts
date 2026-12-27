import { BarController, BarElement, CategoryScale, Chart, LinearScale, Tooltip } from "chart.js";

Chart.register(BarController, BarElement, CategoryScale, LinearScale, Tooltip);

export function distribution(canvas: HTMLCanvasElement, scores: number[], color: string) {
  const low = Math.min(...scores),
    high = Math.max(...scores);
  const width = Math.max(1, Math.ceil((high - low + 1) / 20));
  const counts = new Array<number>(Math.floor((high - low) / width) + 1).fill(0);
  for (const score of scores) counts[Math.floor((score - low) / width)]++;
  const labels = counts.map(
    (_, i) => `${(low + i * width).toFixed(1)}–${(low + (i + 1) * width).toFixed(1)}`,
  );
  const dark = document.documentElement.classList.contains("dark");
  const grid = { color: dark ? "#ffffff12" : "#0000000f" };
  const ticks = { color: dark ? "#a1a1aa" : "#71717a" };
  return new Chart(canvas, {
    type: "bar",
    data: {
      labels,
      datasets: [
        {
          data: counts,
          borderColor: color,
          backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)`,
          borderWidth: 2,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "nearest", axis: "x", intersect: false },
      animation: matchMedia("(prefers-reduced-motion: reduce)").matches ? false : {},
      scales: { x: { grid, ticks }, y: { beginAtZero: true, grid, ticks: { ...ticks, precision: 0 } } },
    },
  });
}
