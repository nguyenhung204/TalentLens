'use client';

interface ScoreChartProps {
  overallScore: number;
  maxScore?: number;
}

function getScoreColor(score: number, max: number) {
  const ratio = score / max;
  if (ratio >= 0.7) return { stroke: 'stroke-green-400', text: 'text-green-400' };
  if (ratio >= 0.4) return { stroke: 'stroke-yellow-400', text: 'text-yellow-400' };
  return { stroke: 'stroke-red-400', text: 'text-red-400' };
}

export function ScoreChart({ overallScore, maxScore = 10 }: ScoreChartProps) {
  const { stroke, text } = getScoreColor(overallScore, maxScore);
  const radius = 70;
  const circumference = 2 * Math.PI * radius;
  const progress = Math.min(overallScore / maxScore, 1);
  const strokeDashoffset = circumference * (1 - progress);

  return (
    <div className="flex flex-col items-center gap-4">
      <div className="relative h-48 w-48">
        <svg
          className="h-full w-full -rotate-90"
          viewBox="0 0 160 160"
          aria-hidden="true"
        >
          {/* Background circle */}
          <circle
            cx="80"
            cy="80"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth="10"
            className="text-white/10"
          />
          {/* Score arc */}
          <circle
            cx="80"
            cy="80"
            r={radius}
            fill="none"
            strokeWidth="10"
            strokeLinecap="round"
            className={stroke}
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffset}
            style={{ transition: 'stroke-dashoffset 0.6s ease-out' }}
          />
        </svg>
        {/* Center score text */}
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span
            className={`text-4xl font-bold ${text}`}
            aria-label={`Overall score: ${overallScore} out of ${maxScore}`}
          >
            {overallScore.toFixed(1)}
          </span>
          <span className="text-sm text-foreground/50">out of {maxScore}</span>
        </div>
      </div>
      <p className="text-sm font-medium text-foreground/70">Overall Score</p>
    </div>
  );
}
