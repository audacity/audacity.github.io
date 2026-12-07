import React from "react";
import { useEntrance } from "../../hooks/useEntrance.js";
import JoinAudioDotComButton from "../button/JoinAudioDotComButton";

const PANELS = [
  {
    id: "project-page",
    eyebrow: "Easy to manage",
    title: "Keep track of your projects",
    description:
      "Open your projects from the Cloud projects tab, or view them in audio.com.",
  },
  {
    id: "audiocom",
    eyebrow: "Share with ease",
    title: "Publish straight to audio.com",
    description:
      "Upload your project to your profile, or export audio directly to the audio.com community.",
  },
];

function AudioComPanel({ panel, idx, src }) {
  const entrance = useEntrance({ delayMs: 120 + idx * 110 });
  return (
    <article
      ref={entrance.ref}
      className="flex flex-col"
      style={entrance.style}
    >
      <div className="rounded-lg border border-white/10 bg-white/[0.03] overflow-hidden">
        <img
          src={src}
          alt={`${panel.title} — ${panel.eyebrow}`}
          loading="lazy"
          decoding="async"
          draggable={false}
          className="block w-full h-auto"
        />
      </div>
      <div className="mt-6">
        <div
          className="font-mono text-xs tracking-[0.3em] uppercase text-text-contrast/40"
          aria-hidden
        >
          {panel.eyebrow}
        </div>
        <h3 className="mt-3 font-sans font-semibold text-text-contrast text-xl md:text-2xl leading-tight">
          {panel.title}
        </h3>
        <p className="mt-3 text-text-contrast/65 text-base leading-relaxed max-w-md">
          {panel.description}
        </p>
      </div>
    </article>
  );
}

/*
  cta: optional { href, matomoEventName, label }. The homepage passes the
  audio.com sign-up link this section took over from the old homepage block,
  with the same campaign tags and Matomo event.
*/
function AudioCom({ images = {}, cta }) {
  const headerEntrance = useEntrance();
  return (
    <section className="bg-background-dark px-6 lg:px-10 py-24 lg:py-32">
      <div className="max-w-[1600px] mx-auto w-full">
        <header
          ref={headerEntrance.ref}
          className="max-w-3xl"
          style={headerEntrance.style}
        >
          <h2 className="font-harmony text-text-contrast text-5xl md:text-6xl lg:text-7xl leading-[1.05]">
            Project paradise
          </h2>
          <p className="mt-6 text-text-contrast/70 text-base md:text-lg">
            Save to the cloud, share with the world. It's that simple with
            audio.com
          </p>
          {cta && (
            <div className="mt-8">
              <JoinAudioDotComButton
                href={cta.href}
                matomoEventName={cta.matomoEventName}
                label={cta.label}
                large
              />
            </div>
          )}
        </header>

        <div className="mt-12 lg:mt-16 grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-12">
          {PANELS.map((panel, idx) => (
            <AudioComPanel
              key={panel.id}
              panel={panel}
              src={images[panel.id]}
              idx={idx}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

export default AudioCom;
