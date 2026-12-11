"use client";

import { useEffect, useRef } from "react";

const spacing = 22;
const radius = 130;

// Inspired by React Bits' Dot Grid, with a local pointer response and no idle loop.
export default function EvidenceDotGrid({ className }: { className: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const surface = canvas?.parentElement;
    const context = canvas?.getContext("2d");
    if (!canvas || !surface || !context) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let width = 0;
    let height = 0;
    let frame = 0;
    let pointer: { x: number; y: number } | null = null;

    function draw() {
      frame = 0;
      if (!context) return;

      context.clearRect(0, 0, width, height);
      for (let y = spacing / 2; y < height; y += spacing) {
        for (let x = spacing / 2; x < width; x += spacing) {
          const offsetX = pointer ? x - pointer.x : 0;
          const offsetY = pointer ? y - pointer.y : 0;
          const distance = pointer ? Math.hypot(offsetX, offsetY) : radius;
          const strength = Math.max(0, 1 - distance / radius);
          const shift = strength * .13;
          const opacity = .08 + (x / width) * .21 + strength * .35;

          context.fillStyle = `rgba(113, 181, 244, ${opacity})`;
          context.beginPath();
          context.arc(x + offsetX * shift, y + offsetY * shift, 1 + strength, 0, Math.PI * 2);
          context.fill();
        }
      }
    }

    function scheduleDraw() {
      if (!frame) frame = window.requestAnimationFrame(draw);
    }

    function resetPointer() {
      pointer = null;
      scheduleDraw();
    }

    function updatePointer(event: PointerEvent) {
      if (reducedMotion.matches || event.pointerType === "touch" || !canvas) return;
      const bounds = canvas.getBoundingClientRect();
      pointer = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
      scheduleDraw();
    }

    const resize = new ResizeObserver(([entry]) => {
      width = entry.contentRect.width;
      height = entry.contentRect.height;
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      scheduleDraw();
    });

    resize.observe(canvas);
    surface.addEventListener("pointermove", updatePointer);
    surface.addEventListener("pointerleave", resetPointer);
    reducedMotion.addEventListener("change", resetPointer);

    return () => {
      window.cancelAnimationFrame(frame);
      resize.disconnect();
      surface.removeEventListener("pointermove", updatePointer);
      surface.removeEventListener("pointerleave", resetPointer);
      reducedMotion.removeEventListener("change", resetPointer);
    };
  }, []);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}
