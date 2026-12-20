  // Auto-plan upgrades to close advisories when slots are available (Stage 1 behavior)
  // Only do this if no explicit upgrades were provided and slots are specified
  if (body.slots && body.upgrades === undefined) {
    // Get all exposures for deployments that haven't been upgraded yet
    const exposures = state.exposures || [];
    
    // Group exposures by deployment
    const deploymentExposures = {};
    for (const exp of exposures) {
      if (!deploymentExposures[exp.deployment_id]) {
        deploymentExposures[exp.deployment_id] = [];
      }
      deploymentExposures[exp.deployment_id].push(exp);
    }
    
    // For each deployment, try to find upgrades that close advisories
    for (const deploymentId of Object.keys(deploymentExposures)) {
      if (totalSlots >= body.slots) break;
      
      if (deploymentDone[deploymentId]) continue;
      
      // Check if deployment is in its window
      const deployment = state.deployments.find(d => d.deployment_id === deploymentId);
      if (!deployment) continue;
      
      // Check if deployment is frozen on day 0
      if (state.freezes && state.freezes.some(f => 
          f.deployment_id === deploymentId && 
          f.from <= 0 && 0 <= f.until)) {
        continue;
      }
      
      for (const exp of deploymentExposures[deploymentId]) {
        if (totalSlots >= body.slots) break;
        
        // Find advisories for this package that have a fixed version newer than what deployment runs
        const deploymentVersion = deployment.packages.find(p => 
          p.ecosystem === exp.ecosystem && p.package === exp.package)?.version;
        
        if (!deploymentVersion) continue;
        
        for (const advisory of state.advisories) {
          if (advisory.ecosystem !== exp.ecosystem || advisory.package !== exp.package) continue;
          
          // Check if advisory has a fixed version
          if (!advisory.ranges || !advisory.ranges[0] || !advisory.ranges[0].fixed) continue;
          
          const fixedVersion = advisory.ranges[0].fixed;
          
          try {
            // Check if fixed version is newer than deployment version
            const cmp = compareVersions(exp.ecosystem, deploymentVersion, fixedVersion);
            if (cmp >= 0) continue; // Already at or newer than fixed version
            
            // This upgrade would close the advisory
            const eco = exp.ecosystem;
            const pkg = exp.package;
            const ver = fixedVersion;
            const key = eco + ':' + ver;
            
            // Check if we can share a slot (same eco+version already in plan)
            if (!ecosystemVersionSlots[key]) {
              ecosystemVersionSlots[key] = true;
              totalSlots += 1;
            }
            
            upgrades.push({ ecosystem: eco, package: pkg, version: ver });
            deploymentDone[deploymentId] = { ecosystem: eco, package: pkg, target: ver };
            break; // Found one upgrade for this deployment
          } catch (e) {
            // Version comparison error, skip this advisory
            continue;
          }
        }
        
        if (deploymentDone[deploymentId]) break; // Break exposure loop
      }
    }
  }
