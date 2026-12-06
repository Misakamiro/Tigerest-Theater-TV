define(['modules/viewmanager/baseview.js'],function(base){
    const Base=base.default||base;
    function Grid(){Base.apply(this,arguments);}
    Grid.prototype=Object.create(Base.prototype);
    Grid.prototype.constructor=Grid;
    Grid.prototype.onResume=function(){Base.prototype.onResume.apply(this,arguments);
        window.TigerestTvCatalog.resumeWebLibrary(this.params?.parentId||(/favorites/i.test(location.hash)?'tigerest-favorites':''));};
    return {default:Grid};
});
