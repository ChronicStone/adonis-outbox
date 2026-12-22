<template>
  <section class="closing wrap" aria-labelledby="closing-title" data-reveal>
    <!-- The joint of the hero, drawn once more as a single line. -->
    <svg viewBox="0 0 1200 34" aria-hidden="true">
      <path
        d="M0 33H446l-13-32h74l-13 32H576l-13-32h74l-13 32H706l-13-32h74l-13 32H1200"
        vector-effect="non-scaling-stroke"
      />
    </svg>
    <h2 id="closing-title">Keep your jobs with&nbsp;your&nbsp;data.</h2>
    <div class="cta">
      <NuxtLink class="btn" to="/getting-started/introduction">Read the docs</NuxtLink>
      <LandingCommand />
    </div>
  </section>
</template>

<style scoped>
.closing {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 190px 0 200px;
  text-align: center;
}

svg {
  width: 100%;
  fill: none;
  stroke: rgba(255, 255, 255, 0.2);
  -webkit-mask: linear-gradient(90deg, transparent, #000 38% 62%, transparent);
  mask: linear-gradient(90deg, transparent, #000 38% 62%, transparent);
}

.landing h2 {
  margin-top: 96px;
}

.cta {
  justify-content: center;
  margin-top: 40px;
}

@media (max-width: 999px) {
  .closing {
    padding: 120px 0 130px;
  }

  svg {
    width: 200%;
  }

  .landing h2 {
    margin-top: 64px;
  }
}
</style>
