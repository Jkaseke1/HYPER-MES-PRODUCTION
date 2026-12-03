using System;
using System.Net;
using System.Web.Http;

namespace SDK_Test
{
    [RoutePrefix("api/v1/manufacturing-processes/native")]
    public class NativeManufacturingController : ApiController
    {
        [HttpGet, Route("latest-reference")]
        public IHttpActionResult LatestReference()
        {
            try
            {
                return Ok(NativeManufacturingService.LatestReference());
            }
            catch (Exception ex)
            {
                return Content(HttpStatusCode.BadRequest, new
                {
                    status = "failed",
                    message = ex.Message,
                    environment = SageRuntime.EnvironmentName,
                    companyDatabase = SageRuntime.CompanyDatabase
                });
            }
        }

        [HttpPost, Route("issue/validate")]
        public IHttpActionResult ValidateIssue(ManufacturingProcessRequest r) => Execute(r, false, true);

        [HttpPost, Route("issue/post")]
        public IHttpActionResult PostIssue(ManufacturingProcessRequest r) => Execute(r, true, true);

        [HttpPost, Route("complete/validate")]
        public IHttpActionResult ValidateComplete(ManufacturingProcessRequest r) => Execute(r, false, false);

        [HttpPost, Route("complete/post")]
        public IHttpActionResult PostComplete(ManufacturingProcessRequest r) => Execute(r, true, false);

        private IHttpActionResult Execute(ManufacturingProcessRequest r, bool commit, bool reserve)
        {
            try
            {
                if (r == null) return BadRequest("A native manufacturing request is required.");
                return Ok(NativeManufacturingService.Run(r, commit, reserve));
            }
            catch (Exception ex)
            {
                return Content(HttpStatusCode.BadRequest, new
                {
                    status = "blocked",
                    message = ex.Message,
                    environment = SageRuntime.EnvironmentName,
                    companyDatabase = SageRuntime.CompanyDatabase
                });
            }
        }
    }
}
